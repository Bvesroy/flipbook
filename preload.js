const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Menu commands the main process can push into the renderer.
const MENU_CHANNELS = ['menu:settings', 'menu:import', 'menu:importFolder', 'menu:addFolder', 'menu:newCollection', 'menu:view', 'menu:layout',
  'menu:toggleSidebar', 'menu:toggleInspector', 'menu:search', 'menu:openSelected', 'menu:toggleFavorite',
  'menu:nextPage', 'menu:prevPage', 'menu:addBookmark', 'menu:editPages', 'menu:downloadOffline',
  'menu:removeOffline', 'menu:removeSelected', 'menu:deleteSelected', 'menu:exportBackup', 'menu:importRestore',
  // tab system
  'menu:newTab', 'menu:closeTab', 'menu:closeAllTabs', 'menu:reopenTab', 'menu:selectTab', 'menu:nextTab',
  'menu:prevTab', 'menu:saveWorkspace', 'menu:snapshotWorkspace', 'menu:restoreSession', 'menu:splitView',
  'menu:toggleTabBar', 'menu:newJournal'];

// Batch 3: one narrow bridge over the 72 `learn3:*` channels. Errors are
// normalised to `{ code, message }` so the renderer can branch on a code rather
// than parse a message. No SQL, file path or raw row crosses this boundary.
const call3 = (channel, ...args) =>
  ipcRenderer.invoke(channel, ...args).catch((err) => {
    throw { code: (err && err.code) || 'INTERNAL', message: (err && err.message) || String(err) };
  });

contextBridge.exposeInMainWorld('flipbook', {
  platform: process.platform,
  ping: () => ipcRenderer.invoke('ping'),
  getAppPath: () => ipcRenderer.invoke('getAppPath'),
  openJournalWindow: (options) => ipcRenderer.send('journal:open-window', { create: Boolean(options && options.create) }),
  openCorsoeWindow: (options) => ipcRenderer.send('corsoe:open-window', {
    courseId: options && options.courseId ? String(options.courseId) : null,
    lessonId: options && options.lessonId != null ? Number(options.lessonId) : null,
  }),
  getCorsoeUrl: () => ipcRenderer.invoke('corsoe:get-url'),
  openMainWindow: () => ipcRenderer.send('window:open-main'),

  // Batch 4 Book Intelligence (Features 31-40). One narrow namespace over the
  // locked `bookintel:*` channels. No file paths, handles or raw SQL rows cross
  // this bridge; every call answers with C.ok / C.fail.
  bookIntel: (() => {
    const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
    const api = {
      status: () => invoke('bookintel:status'),
      scan: (bookId, opts) => invoke('bookintel:scan', bookId, opts || {}),
      scanBatch: (ids, opts) => invoke('bookintel:scan:batch', ids || [], opts || {}),
      metadataGet: (bookId) => invoke('bookintel:metadata:get', bookId),
      metadataCorrect: (bookId, patch) => invoke('bookintel:metadata:correct', bookId, patch || {}),
      metadataHistory: (bookId) => invoke('bookintel:metadata:history', bookId),
      relationsList: (bookId) => invoke('bookintel:relations:list', bookId),
      relationsInfer: (ids) => invoke('bookintel:relations:infer', ids || []),
      relationsSet: (a, b, type, status) => invoke('bookintel:relations:set', a, b, type, status || 'inferred'),
      relationsGroups: () => invoke('bookintel:relations:groups'),
      relationsChronology: (bookId) => invoke('bookintel:relations:chronology', bookId),
      dnaGet: (bookId) => invoke('bookintel:dna:get', bookId),
      dnaRebuild: (bookId) => invoke('bookintel:dna:rebuild', bookId),
      dnaCorrect: (bookId, patch) => invoke('bookintel:dna:correct', bookId, patch || {}),
      dnaExplore: (bookId) => invoke('bookintel:dna:explore', bookId),
      structureGet: (bookId) => invoke('bookintel:structure:get', bookId),
      structureRebuild: (bookId) => invoke('bookintel:structure:rebuild', bookId),
      structureSearch: (bookId, q) => invoke('bookintel:structure:search', bookId, q),
      passagesSearch: (q, filters) => invoke('bookintel:passages:search', q, filters || {}),
      passagesIndex: (bookId) => invoke('bookintel:passages:index', bookId),
      figuresList: (filters) => invoke('bookintel:figures:list', filters || {}),
      figuresSearch: (q) => invoke('bookintel:figures:search', q),
      figuresCompare: (a, b) => invoke('bookintel:figures:compare', a, b),
      figuresExtract: (bookId) => invoke('bookintel:figures:extract', bookId),
      equationsList: (filters) => invoke('bookintel:equations:list', filters || {}),
      equationsSearch: (q) => invoke('bookintel:equations:search', q),
      equationsRelated: (id) => invoke('bookintel:equations:related', id),
      equationsExtract: (bookId) => invoke('bookintel:equations:extract', bookId),
      citationsList: (bookId) => invoke('bookintel:citations:list', bookId),
      citationsResolve: (id) => invoke('bookintel:citations:resolve', id),
      citationsNetwork: (ids) => invoke('bookintel:citations:network', ids || []),
      citationsExtract: (bookId) => invoke('bookintel:citations:extract', bookId),
      analyticsOverview: (filters) => invoke('bookintel:analytics:overview', filters || {}),
      analyticsHeatmap: (filters) => invoke('bookintel:analytics:heatmap', filters || {}),
      analyticsJourney: (bookId) => invoke('bookintel:analytics:journey', bookId),
      analyticsConfigure: (patch) => invoke('bookintel:analytics:configure', patch || {}),
      analyticsUnfinished: () => invoke('bookintel:analytics:unfinished'),
      analyticsSubjects: () => invoke('bookintel:analytics:subjects'),
      compareRun: (input) => invoke('bookintel:compare:run', input || {}),
      compareSave: (result) => invoke('bookintel:compare:save', result),
      compareList: () => invoke('bookintel:compare:list'),
      compareGet: (id) => invoke('bookintel:compare:get', id),
      jobsList: (filters) => invoke('bookintel:jobs:list', filters || {}),
      jobsPause: (id) => invoke('bookintel:jobs:pause', id),
      jobsResume: (id) => invoke('bookintel:jobs:resume', id),
      jobsCancel: (id) => invoke('bookintel:jobs:cancel', id),
      jobsRetry: (id) => invoke('bookintel:jobs:retry', id),
      settingsGet: (key) => invoke('bookintel:settings:get', key),
      settingsSet: (key, value) => invoke('bookintel:settings:set', key, value),
      geminiStatus: () => invoke('bookintel:gemini-status'),
      geminiProfile: (bookId, opts) => invoke('bookintel:gemini-profile', bookId, opts || {}),
      geminiAsk: (input) => invoke('bookintel:gemini-ask', input || {}),
      geminiExplain: (input) => invoke('bookintel:gemini-explain', input || {}),
      geminiSynthesize: (input) => invoke('bookintel:gemini-synthesize', input || {}),
      geminiStudyCards: (bookId, opts) => invoke('bookintel:gemini-study-cards', bookId, opts || {}),
      geminiCompare: (input) => invoke('bookintel:gemini-compare', input || {}),
      onEvent: (handler) => {
        if (typeof handler !== 'function') return () => {};
        const listener = (_event, message) => handler(message);
        ipcRenderer.on('bookintel:event', listener);
        return () => ipcRenderer.removeListener('bookintel:event', listener);
      }
    };
    return api;
  })(),

  // Settings. One namespace, one envelope ({ ok, ...payload }), so the renderer
  // has a single error shape and never sees a raw rejection from a validation
  // failure. `onChanged` subscribes to the main process's broadcast: a setting
  // changed from a menu command must reach every open window, not just the one
  // that asked.
  settings: {
    ready: () => ipcRenderer.invoke('settings:ready'),
    registry: () => ipcRenderer.invoke('settings:registry'),
    get: (id) => ipcRenderer.invoke('settings:get', id),
    getMany: (ids) => ipcRenderer.invoke('settings:getMany', ids),
    getAll: (filter) => ipcRenderer.invoke('settings:getAll', filter || {}),
    set: (id, value) => ipcRenderer.invoke('settings:set', id, value),
    setMany: (patch, options) => ipcRenderer.invoke('settings:setMany', patch, options || {}),
    reset: (id) => ipcRenderer.invoke('settings:reset', id),
    resetCategory: (category) => ipcRenderer.invoke('settings:resetCategory', category),
    resetAll: (options) => ipcRenderer.invoke('settings:resetAll', options || {}),
    search: (query, options) => ipcRenderer.invoke('settings:search', query, options || {}),
    profiles: () => ipcRenderer.invoke('settings:profiles'),
    profile: (id) => ipcRenderer.invoke('settings:profile', id),
    activateProfile: (id) => ipcRenderer.invoke('settings:activateProfile', id),
    createProfile: (input) => ipcRenderer.invoke('settings:createProfile', input),
    duplicateProfile: (id, name) => ipcRenderer.invoke('settings:duplicateProfile', id, name),
    updateProfile: (id, patch) => ipcRenderer.invoke('settings:updateProfile', id, patch),
    removeProfile: (id) => ipcRenderer.invoke('settings:removeProfile', id),
    exportProfile: (id) => ipcRenderer.invoke('settings:exportProfile', id),
    importProfile: (document) => ipcRenderer.invoke('settings:importProfile', document),
    history: (options) => ipcRenderer.invoke('settings:history', options || {}),
    undo: (count) => ipcRenderer.invoke('settings:undo', count),
    undoBatch: (batchId) => ipcRenderer.invoke('settings:undoBatch', batchId),
    customisation: () => ipcRenderer.invoke('settings:customisation'),
    patchCustomisation: (patch) => ipcRenderer.invoke('settings:patchCustomisation', patch),
    visited: (id) => ipcRenderer.invoke('settings:visited', id),
    export: () => ipcRenderer.invoke('settings:export'),
    import: (document, options) => ipcRenderer.invoke('settings:import', document, options || {}),
    migrateLegacy: (legacy) => ipcRenderer.invoke('settings:migrateLegacy', legacy),
    onChanged: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('settings:changed', listener);
      return () => ipcRenderer.removeListener('settings:changed', listener);
    }
  },

  // About: the running version and the changelog on disk.
  appInfo: () => ipcRenderer.invoke('app:info'),
  changelog: () => ipcRenderer.invoke('app:changelog'),

  // Diagnostics: measured on demand, never polled from here. The panel asks for
  // one sample while it is visible and stops asking when it closes.
  diagnostics: {
    sample: (options) => ipcRenderer.invoke('diagnostics:sample', options || {}),
    export: (payload) => ipcRenderer.invoke('diagnostics:export', payload || {})
  },

  // library
  listBooks: (opts) => ipcRenderer.invoke('books:list', opts || {}),
  importBooks: () => ipcRenderer.invoke('books:import'),
  importFolder: () => ipcRenderer.invoke('books:importFolder'),
  pickPaths: (opts) => ipcRenderer.invoke('books:pickPaths', opts || {}),
  // Accepts a dropped File, a list of them, or plain paths. A File that has no
  // resolvable path is passed through as `null` so the main process can say why
  // rather than answering "0 imported, 0 failed", which described nothing.
  importPaths: (input) => {
    const list = Array.isArray(input) ? input : [input];
    const paths = list.map((entry) => {
      if (typeof entry === 'string') return entry;
      if (!entry) return null;
      try {
        return webUtils.getPathForFile(entry) || null;
      } catch (_) {
        return null;
      }
    });
    return ipcRenderer.invoke('books:importPaths', paths);
  },
  removeBook: (id) => ipcRenderer.invoke('books:remove', id),

  // Removing an entry and deleting a file are different promises; they get
  // different channels so a caller has to say which one it means.
  removeFromLibrary: (id) => ipcRenderer.invoke('library:remove', id),
  deleteFile: (id) => ipcRenderer.invoke('library:delete', id),
  capabilities: (id) => ipcRenderer.invoke('library:capabilities', id),
  confirmDelete: (opts) => ipcRenderer.invoke('dialog:confirmDelete', opts),
  fileStates: (ids) => ipcRenderer.invoke('library:fileStates', ids),
  lastTrashed: () => ipcRenderer.invoke('library:lastTrashed'),
  revealInFinder: (id) => ipcRenderer.invoke('library:revealInFinder', id),
  downloadOffline: (id) => ipcRenderer.invoke('library:downloadOffline', id),
  // The handler is registered as 'offline:remove' (main/ipc.js); the channel
  // named here previously was 'library:removeOffline', which nothing answers.
  removeOffline: (id) => ipcRenderer.invoke('offline:remove', id),
  onLibraryChanged: (handler) => {
    ipcRenderer.on('library:changed', () => handler());
  },
  recentBooks: () => ipcRenderer.invoke('books:recent'),
  homeRecommendations: (opts) => ipcRenderer.invoke('home:recommendations', opts || {}),
  refreshHomeRecommendations: () => ipcRenderer.invoke('home:refreshRecommendations'),

  // Library Explorer. Every call goes to main/explorer/, which owns the
  // indexing service, the query surface and the organize service. The renderer
  // never composes SQL and never touches a file.
  explorer: {
    status: () => ipcRenderer.invoke('explorer:status'),
    index: (opts) => ipcRenderer.invoke('explorer:index:run', opts || {}),
    cancelIndex: () => ipcRenderer.invoke('explorer:index:cancel'),
    snapshot: (params) => ipcRenderer.invoke('explorer:snapshot', params || {}),
    facets: (params) => ipcRenderer.invoke('explorer:facets', params || {}),
    timeline: (params) => ipcRenderer.invoke('explorer:timeline', params || {}),
    stats: (params) => ipcRenderer.invoke('explorer:stats', params || {}),
    folders: (params) => ipcRenderer.invoke('explorer:folders', params || {}),
    categories: (params) => ipcRenderer.invoke('explorer:categories', params || {}),
    graph: (params) => ipcRenderer.invoke('explorer:graph', params || {}),
    duplicates: (params) => ipcRenderer.invoke('explorer:duplicates', params || {}),
    move: (params) => ipcRenderer.invoke('explorer:organize:move', params || {}),
    moveToDirectory: (params) => ipcRenderer.invoke('explorer:organize:moveToDirectory', params || {}),
    rename: (params) => ipcRenderer.invoke('explorer:organize:rename', params || {}),
    renameFile: (params) => ipcRenderer.invoke('explorer:organize:renameFile', params || {}),
    batch: (params) => ipcRenderer.invoke('explorer:organize:batch', params || {}),
    trash: (params) => ipcRenderer.invoke('explorer:organize:trash', params || {}),
    restore: (params) => ipcRenderer.invoke('explorer:organize:restore', params || {}),
    trashList: () => ipcRenderer.invoke('explorer:trash:list'),
    collections: {
      list: () => ipcRenderer.invoke('explorer:collections:list'),
      create: (params) => ipcRenderer.invoke('explorer:collections:create', params || {}),
      update: (id, patch) => ipcRenderer.invoke('explorer:collections:update', id, patch || {}),
      remove: (id) => ipcRenderer.invoke('explorer:collections:delete', id),
      resolve: (id) => ipcRenderer.invoke('explorer:collections:resolve', id)
    },
    open: (id) => ipcRenderer.invoke('explorer:open', id),
    reveal: (id) => ipcRenderer.invoke('explorer:reveal', id),
    // main -> renderer: a scan reports its progress between files rather than
    // after a tree, so a large library shows movement instead of a frozen bar.
    onIndexProgress: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('explorer:index:progress', listener);
      return () => ipcRenderer.removeListener('explorer:index:progress', listener);
    }
  },
  listFolders: () => ipcRenderer.invoke('folders:list'),
  updateBook: (id, patch) => ipcRenderer.invoke('books:update', id, patch),
  toggleFavorite: (id) => ipcRenderer.invoke('books:toggleFavorite', id),
  setBookShelf: (id, shelf) => ipcRenderer.invoke('books:shelf', { id, shelf: shelf == null ? null : shelf }),
  libraryShelf: (shelf, opts) => ipcRenderer.invoke('library:shelf', shelf, opts || {}),
  createFolder: (name) => ipcRenderer.invoke('folders:create', name),
  renameFolder: (id, name) => ipcRenderer.invoke('folders:rename', id, name),
  deleteFolder: (id) => ipcRenderer.invoke('folders:delete', id),
  assignCollection: (bookId, folderId) => ipcRenderer.invoke('folders:assign', bookId, folderId),
  collectionBooks: (id, opts) => ipcRenderer.invoke('folders:books', id, opts || {}),
  syncCollection: (id) => ipcRenderer.invoke('folders:syncCollection', id),
  onCollectionUpdated: (cb) => {
    const l = (_, payload) => cb(payload);
    ipcRenderer.on('folders:collectionUpdated', l);
    return () => ipcRenderer.removeListener('folders:collectionUpdated', l);
  },

  // folder links: real directories that can be opened and browsed
  folders: {
    addLink: (input) => ipcRenderer.invoke('folders:addLink', input),
    addFromDialog: () => ipcRenderer.invoke('folders:addFromDialog'),
    list: () => ipcRenderer.invoke('folders:listLinks'),
    resolve: (id) => ipcRenderer.invoke('folders:resolve', id),
    resolveChild: (parentId, child) => ipcRenderer.invoke('folders:resolveChild', parentId, child),
    remove: (id) => ipcRenderer.invoke('folders:removeLink', id),
    delete: (id) => ipcRenderer.invoke('folders:deleteLink', id),
    capabilities: (id) => ipcRenderer.invoke('folders:capabilities', id),
    rename: (id, name) => ipcRenderer.invoke('folders:renameLink', id, name),
    revealInFinder: (id) => ipcRenderer.invoke('folders:revealInFinder', id),
    importContents: (id, opts) => ipcRenderer.invoke('folders:importContents', id, opts || {}),
    extractAll: () => ipcRenderer.invoke('folders:extractAll'),
    openFile: (folderId, name) => ipcRenderer.invoke('folders:openFile', folderId, name),
    // main -> renderer: a fresher listing for a folder that was painted from
    // cache, so the view can patch itself instead of waiting for the network.
    onListing: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('folders:listing', listener);
      return () => ipcRenderer.removeListener('folders:listing', listener);
    }
  },

  // arXiv research portal. Every call goes to the main process, which owns the
  // rate limiter and the network; nothing here can reach a host directly.
  research: {
    overview: (opts) => ipcRenderer.invoke('research:overview', opts || {}),
    search: (params) => ipcRenderer.invoke('research:search', params || {}),
    latest: (params) => ipcRenderer.invoke('research:latest', params || {}),
    popular: (params) => ipcRenderer.invoke('research:popular', params || {}),
    paper: (arxivId) => ipcRenderer.invoke('research:paper', arxivId),
    categories: () => ipcRenderer.invoke('research:categories'),
    findCategory: (id) => ipcRenderer.invoke('research:findCategory', id),
    save: (paper) => ipcRenderer.invoke('research:save', paper),
    unsave: (bookId, opts) => ipcRenderer.invoke('research:unsave', bookId, opts || {}),
    saved: (params) => ipcRenderer.invoke('research:saved', params || {}),
    history: () => ipcRenderer.invoke('research:history'),
    download: (bookId, opts) => ipcRenderer.invoke('research:download', bookId, opts || {}),
    cancelDownload: (bookId) => ipcRenderer.invoke('research:cancelDownload', bookId),
    removeDownload: (bookId) => ipcRenderer.invoke('research:removeDownload', bookId),
    downloadStatus: () => ipcRenderer.invoke('research:downloadStatus'),
    checkUpdates: () => ipcRenderer.invoke('research:checkUpdates'),
    applyUpdate: (arxivId, opts) => ipcRenderer.invoke('research:applyUpdate', arxivId, opts || {}),
    citation: (params) => ipcRenderer.invoke('research:citation', params || {}),
    status: () => ipcRenderer.invoke('research:status'),
    settings: (patch) => ipcRenderer.invoke('research:settings', patch),
    chooseDownloadDir: () => ipcRenderer.invoke('research:chooseDownloadDir'),
    openExternal: (url) => ipcRenderer.invoke('research:openExternal', url),
    // main -> renderer
    onProgress: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('research:progress', listener);
      return () => ipcRenderer.removeListener('research:progress', listener);
    },
    onChanged: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('research:changed', listener);
      return () => ipcRenderer.removeListener('research:changed', listener);
    }
  },

  // Research Discovery.
  //
  // A separate namespace from `research` above, which is the arXiv portal. Two
  // features, two data models: nothing here can read or alter an arXiv download,
  // and nothing in the portal can reach the discovery catalogue.
  //
  // Every method resolves to an envelope (`{ ok, ... }`) rather than rejecting,
  // because the main side already returns `{ ok: false, error, code }` and the
  // renderer should never have to tell a throw from a refusal.
  discovery: {
    status: () => ipcRenderer.invoke('discovery:status'),
    settings: {
      get: () => ipcRenderer.invoke('discovery:settings:get'),
      update: (patch) => ipcRenderer.invoke('discovery:settings:update', patch || {})
    },
    sources: () => ipcRenderer.invoke('discovery:sources'),
    setSourceKey: (sourceId, key) => ipcRenderer.invoke('discovery:sources:set-key', { sourceId, key }),
    testSourceConnection: (sourceId) => ipcRenderer.invoke('discovery:sources:test-connection', { sourceId }),
    resetSource: (sourceId) => ipcRenderer.invoke('discovery:sources:reset', { sourceId }),
    setSourceEnabled: (sourceId, enabled) => ipcRenderer.invoke('discovery:sources:set-enabled', { sourceId, enabled }),
    sourceRateLimits: () => ipcRenderer.invoke('discovery:sources:rate-limits'),

    // The reader panel: returns a cached payload immediately, refreshes behind.
    onDocumentOpen: (params) => ipcRenderer.invoke('discovery:on-open', params || {}),
    related: (params) => ipcRenderer.invoke('discovery:related', params || {}),
    run: (params) => ipcRenderer.invoke('discovery:discover', params || {}),

    // AI Research Discovery panel. `panel` restores the profile and the last
    // session without a network call; `runPanel` performs a real run and writes a
    // session row; `cancelPanel` aborts the run in flight.
    panel: (params) => ipcRenderer.invoke('discovery:panel', params || {}),
    runPanel: (params) => ipcRenderer.invoke('discovery:panel:run', params || {}),
    cancelPanel: (params) => ipcRenderer.invoke('discovery:panel:cancel', params || {}),
    profileFor: (params) => ipcRenderer.invoke('discovery:profile', params || {}),
    insights: (params) => ipcRenderer.invoke('discovery:insights', params || {}),
    importPaper: (params) => ipcRenderer.invoke('discovery:import', params || {}),

    search: (params) => ipcRenderer.invoke('discovery:search', params || {}),
    recent: (params) => ipcRenderer.invoke('discovery:recent', params || {}),
    gaps: (params) => ipcRenderer.invoke('discovery:gaps', params || {}),
    dismiss: (canonicalKey, undo) => ipcRenderer.invoke('discovery:dismiss', { canonicalKey, undo: Boolean(undo) }),

    graph: {
      around: (params) => ipcRenderer.invoke('discovery:graph:around', params || {}),
      paths: (params) => ipcRenderer.invoke('discovery:graph:paths', params || {}),
      bridges: (params) => ipcRenderer.invoke('discovery:graph:bridges', params || {}),
      clusters: (params) => ipcRenderer.invoke('discovery:graph:clusters', params || {})
    },

    queue: {
      add: (params) => ipcRenderer.invoke('discovery:queue:add', params || {}),
      list: (params) => ipcRenderer.invoke('discovery:queue:list', params || {}),
      update: (params) => ipcRenderer.invoke('discovery:queue:update', params || {}),
      remove: (canonicalKey) => ipcRenderer.invoke('discovery:queue:remove', { canonicalKey }),
      next: () => ipcRenderer.invoke('discovery:queue:next')
    },

    profile: {
      recompute: () => ipcRenderer.invoke('discovery:profile:recompute'),
      interests: () => ipcRenderer.invoke('discovery:profile:interests')
    },

    notifications: {
      list: (params) => ipcRenderer.invoke('discovery:notifications:list', params || {}),
      mark: (params) => ipcRenderer.invoke('discovery:notifications:mark', params || {}),
      markAll: (status) => ipcRenderer.invoke('discovery:notifications:mark-all', { status }),
      clear: () => ipcRenderer.invoke('discovery:notifications:clear')
    },

    analyst: {
      ask: (params) => ipcRenderer.invoke('discovery:analyst:ask', params || {}),
      compare: (params) => ipcRenderer.invoke('discovery:analyst:compare', params || {}),
      action: (params) => ipcRenderer.invoke('discovery:analyst:action', params || {})
    },

    activity: {
      clear: () => ipcRenderer.invoke('discovery:activity:clear'),
      list: (params) => ipcRenderer.invoke('discovery:activity:list', params || {}),
      delete: (params) => ipcRenderer.invoke('discovery:activity:delete', params || {})
    },

    paper: (canonicalKey) => ipcRenderer.invoke('discovery:paper:get', { canonicalKey }),
    openExternal: (url) => ipcRenderer.invoke('discovery:open-external', { url }),

    // main -> renderer
    onDiscoveryStart: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('research:discovery-start', listener);
      return () => ipcRenderer.removeListener('research:discovery-start', listener);
    },
    onDiscoveryDone: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('research:discovery-done', listener);
      return () => ipcRenderer.removeListener('research:discovery-done', listener);
    },
    onPanelStart: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('research:panel-start', listener);
      return () => ipcRenderer.removeListener('research:panel-start', listener);
    },
    onPanelDone: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('research:panel-done', listener);
      return () => ipcRenderer.removeListener('research:panel-done', listener);
    },
    onPanelCancelled: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('research:panel-cancelled', listener);
      return () => ipcRenderer.removeListener('research:panel-cancelled', listener);
    },
    onImported: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('research:imported', listener);
      return () => ipcRenderer.removeListener('research:imported', listener);
    },
    onNotification: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('research:notification', listener);
      return () => ipcRenderer.removeListener('research:notification', listener);
    },
    onSettings: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('research:settings', listener);
      return () => ipcRenderer.removeListener('research:settings', listener);
    }
  },

  // Knowledge Evolution. Reads one graph built from the library and the
  // catalogue, plus its history, clusters, gap analysis, pathways and profile.
  // Every call is resolved in the main process from its own data: the renderer
  // sends identifiers, never a graph or a stored claim.
  knowledge: {
    status: () => ipcRenderer.invoke('knowledge:status'),
    map: (params) => ipcRenderer.invoke('knowledge:map', params || {}),
    node: (id) => ipcRenderer.invoke('knowledge:node', { id }),
    search: (query, limit) => ipcRenderer.invoke('knowledge:search', { query, limit }),
    refresh: (params) => ipcRenderer.invoke('knowledge:refresh', params || {}),

    timeline: (params) => ipcRenderer.invoke('knowledge:timeline', params || {}),
    timelinePoint: (params) => ipcRenderer.invoke('knowledge:timeline:point', params || {}),
    timelineDelta: (params) => ipcRenderer.invoke('knowledge:timeline:delta', params || {}),
    snapshots: (params) => ipcRenderer.invoke('knowledge:snapshots', params || {}),

    clusters: (params) => ipcRenderer.invoke('knowledge:clusters', params || {}),
    clusterInspect: (params) => ipcRenderer.invoke('knowledge:cluster:inspect', params || {}),
    clusterEdit: (params) => ipcRenderer.invoke('knowledge:cluster:edit', params || {}),

    gaps: (params) => ipcRenderer.invoke('knowledge:gaps', params || {}),

    pathway: (params) => ipcRenderer.invoke('knowledge:pathway', params || {}),
    pathwayList: (params) => ipcRenderer.invoke('knowledge:pathway:list', params || {}),
    pathwayGet: (params) => ipcRenderer.invoke('knowledge:pathway:get', params || {}),
    pathwayRemove: (params) => ipcRenderer.invoke('knowledge:pathway:remove', params || {}),

    identity: () => ipcRenderer.invoke('knowledge:identity'),
    identityEdit: (params) => ipcRenderer.invoke('knowledge:identity:edit', params || {}),
    identityClear: (params) => ipcRenderer.invoke('knowledge:identity:clear', params || {}),
    identityReset: () => ipcRenderer.invoke('knowledge:identity:reset'),

    discover: (params) => ipcRenderer.invoke('knowledge:discover', params || {}),
    evolution: (params) => ipcRenderer.invoke('knowledge:evolution', params || {}),
    openExternal: (url) => ipcRenderer.invoke('knowledge:open-external', url)
  },

  // Autonomous deep research agents.
  //
  // A session is started by document id and controlled by session id. The
  // renderer never sends a paper back to be stored, and it never sees a
  // provider, a key or a source client — only agent state, counters and the
  // verified collection.
  agents: {
    status: () => ipcRenderer.invoke('agents:status'),
    start: (params) => ipcRenderer.invoke('agents:start', params || {}),
    session: (sessionId) => ipcRenderer.invoke('agents:session', sessionId),
    sessions: (params) => ipcRenderer.invoke('agents:sessions', params || {}),
    inspect: (params) => ipcRenderer.invoke('agents:inspect', params || {}),
    pause: (sessionId) => ipcRenderer.invoke('agents:pause', sessionId),
    resume: (sessionId) => ipcRenderer.invoke('agents:resume', sessionId),
    cancel: (sessionId) => ipcRenderer.invoke('agents:cancel', sessionId),
    cancelAgent: (sessionId, agentId) => ipcRenderer.invoke('agents:cancel-agent', { sessionId, agentId }),
    retryAgent: (sessionId, agentId) => ipcRenderer.invoke('agents:retry-agent', { sessionId, agentId }),
    remove: (sessionId) => ipcRenderer.invoke('agents:remove', sessionId),
    onEvent: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('agents:event', listener);
      return () => ipcRenderer.removeListener('agents:event', listener);
    }
  },

  // Publications (Quelle).
  //
  // A resolution is a subprocess round trip to the Quelle CLI, so the renderer
  // never builds a command or touches a file: it asks for a query to be
  // resolved and gets a normalised record back. `token` names that record for
  // follow-up actions (add, attach PDF, cite) instead of the renderer sending
  // metadata back to be stored as if it were trusted.
  publications: {
    status: (opts) => ipcRenderer.invoke('quelle:status', opts || {}),
    setup: () => ipcRenderer.invoke('quelle:setup'),
    settings: (patch) => ipcRenderer.invoke('quelle:settings', patch || {}),
    chooseDownloadDir: () => ipcRenderer.invoke('quelle:chooseDownloadDir'),
    schema: () => ipcRenderer.invoke('quelle:schema'),
    cache: () => ipcRenderer.invoke('quelle:cache'),
    resolve: (params) => ipcRenderer.invoke('quelle:resolve', params || {}),
    search: (params) => ipcRenderer.invoke('quelle:search', params || {}),
    findPdf: (params) => ipcRenderer.invoke('quelle:findPdf', params || {}),
    cancelAll: () => ipcRenderer.invoke('quelle:cancelAll'),
    bookState: (bookId) => ipcRenderer.invoke('quelle:bookState', bookId),
    enrich: (params) => ipcRenderer.invoke('quelle:enrich', params || {}),
    save: (params) => ipcRenderer.invoke('quelle:save', params || {}),
    download: (params) => ipcRenderer.invoke('quelle:download', params || {}),
    cancelDownload: (bookId) => ipcRenderer.invoke('quelle:cancelDownload', bookId),
    attachPdf: (params) => ipcRenderer.invoke('quelle:attachPdf', params || {}),
    citation: (params) => ipcRenderer.invoke('quelle:citation', params || {}),
    openExternal: (url) => ipcRenderer.invoke('quelle:openExternal', url),
    // main -> renderer
    onProgress: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('quelle:progress', listener);
      return () => ipcRenderer.removeListener('quelle:progress', listener);
    },
    onChanged: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('quelle:changed', listener);
      return () => ipcRenderer.removeListener('quelle:changed', listener);
    },
    onStatus: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('quelle:status', listener);
      return () => ipcRenderer.removeListener('quelle:status', listener);
    }
  },

  // Anna's Archive acquisitions. Every call goes to the main process, which owns
  // the only code that talks to the mirror and the only code that can read the
  // Z-Library.
  //
  // The renderer can search the catalogue, ask for one record, download a book
  // and prove an account. It cannot choose a path, a URL or a download address,
  // and there is no method here that returns the credential: `credentials.status`
  // answers with a masked hint and the storage backend, nothing more.
  zlib: {
    status: () => ipcRenderer.invoke('zlib:status'),
    settings: (patch) => ipcRenderer.invoke('zlib:settings', patch),
    credentials: {
      status: () => ipcRenderer.invoke('zlib:credentials:status'),
      set: (input) => ipcRenderer.invoke('zlib:credentials:set', input || {}),
      remove: () => ipcRenderer.invoke('zlib:credentials:remove')
    },
    verify: () => ipcRenderer.invoke('zlib:verify'),
    search: (params) => ipcRenderer.invoke('zlib:search', params || {}),
    detail: (params) => ipcRenderer.invoke('zlib:detail', params || {}),
    download: (params) => ipcRenderer.invoke('zlib:download', params || {}),
    cancelDownload: (id) => ipcRenderer.invoke('zlib:cancel', id),
    downloadStatus: () => ipcRenderer.invoke('zlib:downloadStatus'),
    cover: (url) => ipcRenderer.invoke('zlib:cover', url),
    probeMirrors: (opts) => ipcRenderer.invoke('zlib:probe-mirrors', opts || {}),
    openExternal: (url) => ipcRenderer.invoke('zlib:open-external', url),
    revealLibrary: () => ipcRenderer.invoke('zlib:reveal-library'),
    // main -> renderer
    onProgress: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('zlib:progress', listener);
      return () => ipcRenderer.removeListener('zlib:progress', listener);
    },
    onChanged: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('zlib:changed', listener);
      return () => ipcRenderer.removeListener('zlib:changed', listener);
    }
  },

  libgen: {
    status: () => ipcRenderer.invoke('libgen:status'),
    updateSettings: (patch) => ipcRenderer.invoke('libgen:settings', patch),
    mirrors: () => ipcRenderer.invoke('libgen:mirrors'),
    search: (params) => ipcRenderer.invoke('libgen:search', params || {}),
    detail: (params) => ipcRenderer.invoke('libgen:detail', params || {}),
    download: (params) => ipcRenderer.invoke('libgen:download', params || {}),
    cancel: (md5) => ipcRenderer.invoke('libgen:cancel', md5),
    downloadStatus: () => ipcRenderer.invoke('libgen:downloadStatus'),
    openExternal: (url) => ipcRenderer.invoke('libgen:openExternal', url),
    revealLibrary: () => ipcRenderer.invoke('libgen:revealLibrary'),
    // main -> renderer
    onProgress: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('libgen:progress', listener);
      return () => ipcRenderer.removeListener('libgen:progress', listener);
    },
    onChanged: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('libgen:changed', listener);
      return () => ipcRenderer.removeListener('libgen:changed', listener);
    }
  },

  // account secret key out of the macOS Keychain. There is deliberately no
  // method here that returns the key: the renderer can set it, prove it, or
  // delete it, and can never read it back.
  annas: {
    overview: () => ipcRenderer.invoke('annas:overview'),
    status: () => ipcRenderer.invoke('annas:status'),
    settings: (patch) => ipcRenderer.invoke('annas:settings', patch),
    keyStatus: () => ipcRenderer.invoke('annas:keyStatus'),
    setKey: (value, opts) => ipcRenderer.invoke('annas:setKey', String(value == null ? '' : value), opts || {}),
    removeKey: () => ipcRenderer.invoke('annas:removeKey'),
    verifyKey: () => ipcRenderer.invoke('annas:verifyKey'),
    search: (params) => ipcRenderer.invoke('annas:search', params || {}),
    detail: (params) => ipcRenderer.invoke('annas:detail', params || {}),
    covers: (records) => ipcRenderer.invoke('annas:covers', records || []),
    save: (record, opts) => ipcRenderer.invoke('annas:save', record, opts || {}),
    unsave: (target, opts) => ipcRenderer.invoke('annas:unsave', target, opts || {}),
    saved: (params) => ipcRenderer.invoke('annas:saved', params || {}),
    history: () => ipcRenderer.invoke('annas:history'),
    removeHistoryEntry: (id) => ipcRenderer.invoke('annas:removeHistoryEntry', id),
    clearHistory: () => ipcRenderer.invoke('annas:clearHistory'),
    download: (params) => ipcRenderer.invoke('annas:download', params || {}),
    cancelDownload: (md5) => ipcRenderer.invoke('annas:cancelDownload', md5),
    removeDownload: (target) => ipcRenderer.invoke('annas:removeDownload', target),
    downloadStatus: () => ipcRenderer.invoke('annas:downloadStatus'),
    downloads: (params) => ipcRenderer.invoke('annas:downloads', params || {}),
    chooseLibraryDir: () => ipcRenderer.invoke('annas:chooseLibraryDir'),
    revealLibrary: () => ipcRenderer.invoke('annas:revealLibrary'),
    clearCache: () => ipcRenderer.invoke('annas:clearCache'),
    openExternal: (url) => ipcRenderer.invoke('annas:openExternal', url),
    // main -> renderer
    onProgress: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('annas:progress', listener);
      return () => ipcRenderer.removeListener('annas:progress', listener);
    },
    onChanged: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('annas:changed', listener);
      return () => ipcRenderer.removeListener('annas:changed', listener);
    }
  },

  // hierarchical knowledge organization & categories
  // PDF Finder.
  //
  // The renderer asks for a book to be resolved, downloaded, or retried; it never
  // sends a URL, a path, an API key, or a filename. Settings arrive already
  // clamped and secrets arrive as `{has: true}` booleans, so a key typed into the
  // settings pane never comes back out of it.
  finder: {
    status: () => ipcRenderer.invoke('finder:status'),
    settings: (patch) => ipcRenderer.invoke('finder:settings', patch),
    describeSettings: () => ipcRenderer.invoke('finder:settings'),
    credential: (name, value) => ipcRenderer.invoke('finder:credential', { name, value }),
    clearCredential: (name) => ipcRenderer.invoke('finder:credential', { name, clear: true }),
    chooseDownloadDir: () => ipcRenderer.invoke('finder:chooseDownloadDir'),
    find: (bookId) => ipcRenderer.invoke('finder:find', bookId),
    download: (bookId) => ipcRenderer.invoke('finder:download', bookId),
    startBatch: (bookIds, opts) => ipcRenderer.invoke('finder:batch:start', { bookIds, mode: opts && opts.mode }),
    pauseBatch: () => ipcRenderer.invoke('finder:batch:pause'),
    resumeBatch: () => ipcRenderer.invoke('finder:batch:resume'),
    cancelBatch: () => ipcRenderer.invoke('finder:batch:cancel'),
    batchStatus: () => ipcRenderer.invoke('finder:batch:status'),
    retryFailed: (opts) => ipcRenderer.invoke('finder:batch:retryFailed', { mode: opts && opts.mode }),
    retryAfterAuth: (opts) => ipcRenderer.invoke('finder:batch:retryAfterAuth', { mode: opts && opts.mode }),
    history: () => ipcRenderer.invoke('finder:history'),
    clearHistory: () => ipcRenderer.invoke('finder:clearHistory'),
    provenance: (bookId) => ipcRenderer.invoke('finder:provenance', bookId),
    reveal: (bookId) => ipcRenderer.invoke('finder:reveal', bookId),
    // main -> renderer
    onProgress: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('finder:progress', listener);
      return () => ipcRenderer.removeListener('finder:progress', listener);
    },
    onChanged: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('finder:changed', listener);
      return () => ipcRenderer.removeListener('finder:changed', listener);
    }
  },

  categories: {
    list: () => ipcRenderer.invoke('categories:list'),
    tree: (opts) => ipcRenderer.invoke('categories:tree', opts || {}),
    get: (id) => ipcRenderer.invoke('categories:get', id),
    create: (payload) => ipcRenderer.invoke('categories:create', payload),
    update: (id, patch) => ipcRenderer.invoke('categories:update', id, patch),
    move: (id, newParentId) => ipcRenderer.invoke('categories:move', id, newParentId),
    delete: (id) => ipcRenderer.invoke('categories:delete', id),
    books: (id, opts) => ipcRenderer.invoke('categories:books', id, opts || {}),
    assign: (bookId, categoryIds) => ipcRenderer.invoke('categories:assign', bookId, categoryIds),
    bookCategories: (bookId) => ipcRenderer.invoke('categories:bookCategories', bookId),
    path: (id) => ipcRenderer.invoke('categories:path', id),
    merge: (sourceId, targetId) => ipcRenderer.invoke('categories:merge', sourceId, targetId),
    addBook: (categoryId, bookId) => ipcRenderer.invoke('categories:addBook', categoryId, bookId),
    removeBook: (categoryId, bookId) => ipcRenderer.invoke('categories:removeBook', categoryId, bookId)
  },

  // tags
  tags: {
    list: () => ipcRenderer.invoke('tags:list'),
    create: (payload) => ipcRenderer.invoke('tags:create', payload || {}),
    update: (id, patch) => ipcRenderer.invoke('tags:update', id, patch || {}),
    remove: (id) => ipcRenderer.invoke('tags:delete', id),
    forBook: (bookId) => ipcRenderer.invoke('tags:forBook', bookId),
    setForBook: (bookId, tagIds) => ipcRenderer.invoke('tags:setForBook', bookId, tagIds),
    bookTags: (bookId) => ipcRenderer.invoke('tags:bookTags', bookId),
    bookTagDetails: (bookId) => ipcRenderer.invoke('tags:bookTagDetails', bookId),
    setBookTags: (bookId, tagNames) => ipcRenderer.invoke('tags:setBookTags', bookId, tagNames),
    addBookTag: (bookId, tagName) => ipcRenderer.invoke('tags:addBookTag', bookId, tagName),
    removeBookTag: (bookId, tagIdOrName) => ipcRenderer.invoke('tags:removeBookTag', bookId, tagIdOrName),
    delete: (tagId) => ipcRenderer.invoke('tags:delete', tagId),
    rename: (tagId, newName) => ipcRenderer.invoke('tags:rename', tagId, newName),
    books: (tagIdOrName, opts) => ipcRenderer.invoke('tags:books', tagIdOrName, opts || {})
  },

  // Feature 3: text detection, selection, geometry and search.
  //
  // Every call answers with the same envelope the assistant uses, so the reader
  // can tell "this page is a scan and OCR is unavailable" apart from "the engine
  // failed". Progress (indexing, OCR) arrives on 'text:progress'.
  text: {
    open: (bookId) => ipcRenderer.invoke('text:open', bookId),
    close: (bookId) => ipcRenderer.invoke('text:close', bookId),
    page: (bookId, n, opts) => ipcRenderer.invoke('text:page', bookId, n, opts || {}),
    prefetch: (bookId, pages, opts) => ipcRenderer.invoke('text:prefetch', bookId, pages, opts || {}),
    analyze: (bookId, opts) => ipcRenderer.invoke('text:analyze', bookId, opts || {}),
    summary: (bookId) => ipcRenderer.invoke('text:summary', bookId),
    select: (bookId, payload) => ipcRenderer.invoke('text:select', bookId, payload || {}),
    selectAt: (bookId, payload) => ipcRenderer.invoke('text:selectAt', bookId, payload || {}),
    selectUnit: (bookId, payload) => ipcRenderer.invoke('text:selectUnit', bookId, payload || {}),
    quote: (bookId, payload) => ipcRenderer.invoke('text:quote', bookId, payload || {}),
    context: (bookId, payload) => ipcRenderer.invoke('text:context', bookId, payload || {}),
    search: (bookId, query, opts) => ipcRenderer.invoke('text:search', bookId, query, opts || {}),
    indexPages: (bookId, pages, opts) => ipcRenderer.invoke('text:indexPages', bookId, pages, opts || {}),
    buildIndex: (bookId) => ipcRenderer.invoke('text:buildIndex', bookId),
    indexState: (bookId) => ipcRenderer.invoke('text:indexState', bookId),
    ocrStatus: () => ipcRenderer.invoke('text:ocrStatus'),
    cancel: (bookId) => ipcRenderer.invoke('text:cancel', bookId),
    setQuality: (name) => ipcRenderer.invoke('text:setQuality', name),
    stats: () => ipcRenderer.invoke('text:stats'),
    clearCache: (bookId) => ipcRenderer.invoke('text:clearCache', bookId),
    onProgress: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('text:progress', listener);
      return () => ipcRenderer.removeListener('text:progress', listener);
    }
  },

  // ai agent organization workflow
  ai: {
    detectAgents: () => ipcRenderer.invoke('ai:detectAgents'),
    verifyAgent: (agentId, customExecutable) => ipcRenderer.invoke('ai:verifyAgent', agentId, customExecutable),
    saveAgentConfig: (config) => ipcRenderer.invoke('ai:saveAgentConfig', config),
    startOrganize: (opts) => ipcRenderer.invoke('ai:startOrganize', opts || {}),
    cancelOrganize: (sessionId) => ipcRenderer.invoke('ai:cancelOrganize', sessionId),
    applyOrganize: (proposal, opts) => ipcRenderer.invoke('ai:applyOrganize', proposal, opts || {}),
    discardOrganize: (runId, reason) => ipcRenderer.invoke('ai:discardOrganize', runId, reason),
    onProgress: (handler) => {
      const listener = (_e, p) => handler(p);
      ipcRenderer.on('ai:progress', listener);
      return () => ipcRenderer.removeListener('ai:progress', listener);
    },
    onLog: (handler) => {
      const listener = (_e, l) => handler(l);
      ipcRenderer.on('ai:log', listener);
      return () => ipcRenderer.removeListener('ai:log', listener);
    }
  },

  // Flipbook AI: the document assistant. Every call answers with an envelope
  // ({ok, data} or {ok:false, code, message}) so the panel can distinguish a
  // missing key from an unindexed scan. Streaming arrives on 'ai:stream'.
  aiAssist: {
    settings: () => ipcRenderer.invoke('ai:assist:settings'),
    updateSettings: (patch) => ipcRenderer.invoke('ai:assist:updateSettings', patch || {}),
    providers: () => ipcRenderer.invoke('ai:assist:providers'),
    testProvider: (id) => ipcRenderer.invoke('ai:assist:testProvider', id),
    models: (id) => ipcRenderer.invoke('ai:assist:models', id),
    setKey: (id, key) => ipcRenderer.invoke('ai:assist:setKey', id, key),
    clearKey: (id) => ipcRenderer.invoke('ai:assist:clearKey', id),
    approve: (id) => ipcRenderer.invoke('ai:assist:approve', id),
    revoke: (id) => ipcRenderer.invoke('ai:assist:revoke', id),
    needsConsent: (id) => ipcRenderer.invoke('ai:assist:needsConsent', id),
    ocr: () => ipcRenderer.invoke('ai:assist:ocr'),
    doc: (bookId) => ipcRenderer.invoke('ai:assist:doc', bookId),
    index: (bookId, opts) => ipcRenderer.invoke('ai:assist:index', bookId, opts || {}),
    indexStatus: (bookId) => ipcRenderer.invoke('ai:assist:indexStatus', bookId),
    indexCancel: (bookId) => ipcRenderer.invoke('ai:assist:indexCancel', bookId),
    indexClear: (bookId) => ipcRenderer.invoke('ai:assist:indexClear', bookId),
    indexClearAll: () => ipcRenderer.invoke('ai:assist:indexClearAll'),
    newConversation: (bookId) => ipcRenderer.invoke('ai:assist:newConversation', bookId),
    ask: (payload) => ipcRenderer.invoke('ai:assist:ask', payload || {}),
    cancel: (conversationId) => ipcRenderer.invoke('ai:assist:cancel', conversationId),
    history: (conversationId) => ipcRenderer.invoke('ai:assist:history', conversationId),
    clearConversation: (conversationId) => ipcRenderer.invoke('ai:assist:clearConversation', conversationId),
    clearAll: () => ipcRenderer.invoke('ai:assist:clearAll'),
    suggest: (bookId) => ipcRenderer.invoke('ai:assist:suggest', bookId),
    onStream: (handler) => {
      const listener = (_e, event) => handler(event);
      ipcRenderer.on('ai:stream', listener);
      return () => ipcRenderer.removeListener('ai:stream', listener);
    },
    onIndex: (handler) => {
      const listener = (_e, event) => handler(event);
      ipcRenderer.on('ai:index', listener);
      return () => ipcRenderer.removeListener('ai:index', listener);
    },
    onSettings: (handler) => {
      const listener = (_e, event) => handler(event);
      ipcRenderer.on('ai:settings', listener);
      return () => ipcRenderer.removeListener('ai:settings', listener);
    }
  },

  // Automatic organization: the settings, the current state, and a manual run.
  autoOrganize: {
    get: () => ipcRenderer.invoke('ai:autoOrganizeGet'),
    set: (patch) => ipcRenderer.invoke('ai:autoOrganizeSet', patch || {}),
    status: () => ipcRenderer.invoke('ai:autoOrganizeStatus'),
    run: (opts) => ipcRenderer.invoke('ai:autoOrganizeRun', opts || {}),
    onStatus: (handler) => {
      const listener = (_e, status) => handler(status);
      ipcRenderer.on('ai:autoStatus', listener);
      return () => ipcRenderer.removeListener('ai:autoStatus', listener);
    }
  },

  // Archives: the folders AI runs created, grouped category-wise.
  archives: {
    report: (opts) => ipcRenderer.invoke('archives:report', opts || {}),
    folders: () => ipcRenderer.invoke('archives:folders'),
    runs: (limit) => ipcRenderer.invoke('archives:runs', limit),
    onChanged: (handler) => {
      const listener = () => handler();
      ipcRenderer.on('archives:changed', listener);
      return () => ipcRenderer.removeListener('archives:changed', listener);
    }
  },

  // home / browsing / search
  libraryHome: (opts) => ipcRenderer.invoke('library:home', opts || {}),
  libraryAll: (opts) => ipcRenderer.invoke('library:all', opts || {}),
  librarySearch: (query, opts) => ipcRenderer.invoke('library:search', query, opts || {}),
  searchUniversal: (query, filters, opts) => ipcRenderer.invoke('library:searchUniversal', query, filters || {}, opts || {}),
  searchFacets: () => ipcRenderer.invoke('library:searchFacets'),
  reindex: (bookId) => ipcRenderer.invoke('library:reindex', bookId),
  searchIndexStatus: (bookId) => ipcRenderer.invoke('library:searchIndexStatus', bookId),
  libraryFavorites: (opts) => ipcRenderer.invoke('library:favorites', opts || {}),
  libraryInProgress: (limit) => ipcRenderer.invoke('library:inProgress', limit),

  // reading
  openBook: (id) => ipcRenderer.invoke('books:open', id),
  saveProgress: (id, page, sessionStartedAt) => ipcRenderer.invoke('books:saveProgress', id, page, sessionStartedAt),
  readingHistory: (id, limit) => ipcRenderer.invoke('books:readingHistory', id, limit),
  resumePoint: (id) => ipcRenderer.invoke('books:resumePoint', id),
  readFile: (id) => ipcRenderer.invoke('books:readFile', id),

  // cloud streaming: books added by share link, read in place, never stored
  addStreamLinks: (links) => ipcRenderer.invoke('stream:addLinks', links),
  openStream: (id) => ipcRenderer.invoke('stream:open', id),
  readStreamRange: (id, begin, end) => ipcRenderer.invoke('stream:readRange', id, begin, end),
  streamStats: (id) => ipcRenderer.invoke('stream:stats', id),
  setStreamDirection: (id, direction) => ipcRenderer.invoke('stream:setDirection', id, direction),
  prefetchStream: (id, windows) => ipcRenderer.invoke('stream:prefetch', id, windows),
  revalidateStream: (id) => ipcRenderer.invoke('stream:revalidate', id),
  streamCacheInfo: () => ipcRenderer.invoke('stream:cacheInfo'),
  clearStreamCache: (id) => ipcRenderer.invoke('stream:clearCache', id),
  closeStream: (id) => ipcRenderer.invoke('stream:close', id),
  isRemote: (id) => ipcRenderer.invoke('stream:isRemote', id),
  onStreamProgress: (handler) => {
    const listener = (_e, payload) => handler(payload);
    ipcRenderer.on('stream:progress', listener);
    return () => ipcRenderer.removeListener('stream:progress', listener);
  },

  // offline copies of cloud books: download once, read with no network
  offline: {
    download: (id) => ipcRenderer.invoke('offline:download', id),
    cancel: (id) => ipcRenderer.invoke('offline:cancel', id),
    remove: (id) => ipcRenderer.invoke('offline:remove', id),
    status: (id) => ipcRenderer.invoke('offline:status', id),
    usage: () => ipcRenderer.invoke('offline:usage'),
    dir: () => ipcRenderer.invoke('offline:dir')
  },
  // main -> renderer: byte progress for a download, batched to 250 ms
  onStorageProgress: (handler) => {
    const listener = (_e, payload) => handler(payload);
    ipcRenderer.on('storage:progress', listener);
    return () => ipcRenderer.removeListener('storage:progress', listener);
  },
  // main -> renderer: a book's availability changed (download finished, failed,
  // was cancelled or removed)
  onStorageChanged: (handler) => {
    const listener = (_e, payload) => handler(payload);
    ipcRenderer.on('storage:changed', listener);
    return () => ipcRenderer.removeListener('storage:changed', listener);
  },

  // bookmarks / notes
  addBookmark: (bookId, page, label) => ipcRenderer.invoke('bookmarks:add', bookId, page, label),
  listBookmarks: (bookId) => ipcRenderer.invoke('bookmarks:list', bookId),
  removeBookmark: (id) => ipcRenderer.invoke('bookmarks:remove', id),
  removeBookmarkByPage: (bookId, page) => ipcRenderer.invoke('bookmarks:removeByPage', bookId, page),
  toggleBookmark: (bookId, page, label) => ipcRenderer.invoke('bookmarks:toggle', bookId, page, label),
  getBookmarkForPage: (bookId, page) => ipcRenderer.invoke('bookmarks:getForPage', bookId, page),
  bookmarks: {
    add: (bookId, page, label) => ipcRenderer.invoke('bookmarks:add', bookId, page, label),
    list: (bookId) => ipcRenderer.invoke('bookmarks:list', bookId),
    remove: (id) => ipcRenderer.invoke('bookmarks:remove', id),
    removeByPage: (bookId, page) => ipcRenderer.invoke('bookmarks:removeByPage', bookId, page),
    toggle: (bookId, page, label) => ipcRenderer.invoke('bookmarks:toggle', bookId, page, label),
    getForPage: (bookId, page) => ipcRenderer.invoke('bookmarks:getForPage', bookId, page)
  },
  listNotes: (bookId) => ipcRenderer.invoke('notes:list', bookId),

  // Journals. A journal is a document type: `open` returns the same
  // { book, journal } handle shape books:open returns, so a journal tab rides
  // the existing document registry, pane and page-turn engine.
  journal: {
    list: (options) => ipcRenderer.invoke('journal:list', options || {}),
    collections: () => ipcRenderer.invoke('journal:collections'),
    stats: () => ipcRenderer.invoke('journal:stats'),
    get: (id) => ipcRenderer.invoke('journal:get', id),
    open: (id) => ipcRenderer.invoke('journal:open', id),
    create: (patch) => ipcRenderer.invoke('journal:create', patch || {}),
    welcome: () => ipcRenderer.invoke('journal:welcome'),
    update: (id, patch) => ipcRenderer.invoke('journal:update', id, patch || {}),
    updatePage: (id, page, patch) => ipcRenderer.invoke('journal:updatePage', id, page, patch || {}),
    reorderPages: (id, fromIndex, toIndex) => ipcRenderer.invoke('journal:reorderPages', id, fromIndex, toIndex),
    duplicatePage: (id, pageNumber) => ipcRenderer.invoke('journal:duplicatePage', id, pageNumber),
    insertPage: (id, afterPage, pageData) => ipcRenderer.invoke('journal:insertPage', id, afterPage, pageData || {}),
    deletePage: (id, pageNumber) => ipcRenderer.invoke('journal:deletePage', id, pageNumber),
    setCollection: (id, collection) => ipcRenderer.invoke('journal:setCollection', id, collection),
    rename: (id, title) => ipcRenderer.invoke('journal:rename', id, title),
    duplicate: (id, patch) => ipcRenderer.invoke('journal:duplicate', id, patch || {}),
    remove: (id) => ipcRenderer.invoke('journal:remove', id),
    markOpened: (id, page) => ipcRenderer.invoke('journal:markOpened', id, page),
    recentPage: (id, page) => ipcRenderer.invoke('journal:recentPage', id, page),
    bookmark: {
      set: (id, page, label) => ipcRenderer.invoke('journal:bookmark:set', id, page, label),
      remove: (id, page) => ipcRenderer.invoke('journal:bookmark:remove', id, page),
      toggle: (id, page, label) => ipcRenderer.invoke('journal:bookmark:toggle', id, page, label)
    },
    assets: {
      save: (journalId, payload) => ipcRenderer.invoke('journal:assets:save', journalId, payload || {}),
      resolve: (journalId, assetId) => ipcRenderer.invoke('journal:assets:resolve', journalId, assetId)
    },
    history: {
      list: (journalId) => ipcRenderer.invoke('journal:history:list', journalId),
      save: (journalId, docOrLabel, label) => ipcRenderer.invoke('journal:history:save', journalId, docOrLabel, label),
      restore: (journalId, snapshotId) => ipcRenderer.invoke('journal:history:restore', journalId, snapshotId)
    },
    search: (id, query, options) => ipcRenderer.invoke('journal:search', id, query, options || {}),
    toc: (id) => ipcRenderer.invoke('journal:toc', id),
    // Phase 2 — AI assistant
    aiTransform: (options) => ipcRenderer.invoke('journal:ai:transform', options || {}),
    aiSummarizeChapter: (options) => ipcRenderer.invoke('journal:ai:summarizeChapter', options || {}),
    aiExtract: (options) => ipcRenderer.invoke('journal:ai:extract', options || {}),
    aiAsk: (options) => ipcRenderer.invoke('journal:ai:ask', options || {}),
    semanticSearch: (options) => ipcRenderer.invoke('journal:ai:semanticSearch', options || {}),
    autoTag: (options) => ipcRenderer.invoke('journal:ai:autoTag', options || {}),
    detectDuplicates: (options) => ipcRenderer.invoke('journal:ai:detectDuplicates', options || {}),
    generateMindMap: (options) => ipcRenderer.invoke('journal:ai:generateMindMap', options || {}),
    // Phase 2 — Knowledge graph
    buildGraph: (options) => ipcRenderer.invoke('journal:graph:build', options || {}),
    getBacklinks: (options) => ipcRenderer.invoke('journal:graph:backlinks', options || {}),
    getRelated: (options) => ipcRenderer.invoke('journal:graph:related', options || {}),
    getTimeline: (options) => ipcRenderer.invoke('journal:graph:timeline', options || {}),
    getSmartCollections: () => ipcRenderer.invoke('journal:graph:smartCollections'),
    linkSource: (options) => ipcRenderer.invoke('journal:graph:linkSource', options || {}),
    // Phase 2 — Research & citations
    addReference: (options) => ipcRenderer.invoke('journal:research:addReference', options || {}),
    removeReference: (options) => ipcRenderer.invoke('journal:research:removeReference', options || {}),
    formatCitation: (options) => ipcRenderer.invoke('journal:research:formatCitation', options || {}),
    generateBibliography: (options) => ipcRenderer.invoke('journal:research:bibliography', options || {}),
    linkPdfPassage: (options) => ipcRenderer.invoke('journal:research:linkPdfPassage', options || {}),
    listLibrarySources: (options) => ipcRenderer.invoke('journal:research:listLibrarySources', options || {}),
    // Phase 2 — Daily journal, tasks, goals, habits
    getDailyEntry: (options) => ipcRenderer.invoke('journal:daily:getEntry', options || {}),
    getCalendar: (options) => ipcRenderer.invoke('journal:daily:calendar', options || {}),
    addTask: (options) => ipcRenderer.invoke('journal:daily:addTask', options || {}),
    toggleTask: (options) => ipcRenderer.invoke('journal:daily:toggleTask', options || {}),
    addGoal: (options) => ipcRenderer.invoke('journal:daily:addGoal', options || {}),
    updateGoal: (options) => ipcRenderer.invoke('journal:daily:updateGoal', options || {}),
    trackHabit: (options) => ipcRenderer.invoke('journal:daily:trackHabit', options || {}),
    searchHistory: (options) => ipcRenderer.invoke('journal:daily:searchHistory', options || {}),
    onChanged: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('journal:changed', listener);
      return () => ipcRenderer.removeListener('journal:changed', listener);
    }
  },
  addNote: (bookId, page, content) => ipcRenderer.invoke('notes:add', bookId, page, content),

  // Paper textures. The renderer asks for appearances and sends references;
  // it never learns a file path or a download URL, and every mutation answers
  // with the appearance that resulted, so a panel never has to guess what the
  // page now wears.
  paper: {
    overview: () => ipcRenderer.invoke('paper:overview'),
    builtins: (request) => ipcRenderer.invoke('paper:builtins', request || {}),
    textures: (request) => ipcRenderer.invoke('paper:textures', request || {}),
    appearance: (request) => ipcRenderer.invoke('paper:appearance:get', request || {}),
    apply: (request) => ipcRenderer.invoke('paper:appearance:apply', request || {}),
    customize: (request) => ipcRenderer.invoke('paper:appearance:customize', request || {}),
    clear: (request) => ipcRenderer.invoke('paper:appearance:clear', request || {}),
    journal: (request) => ipcRenderer.invoke('paper:journal', typeof request === 'object' && request ? request : { bookId: request }),
    preview: (request) => ipcRenderer.invoke('paper:preview', request || {}),
    sources: () => ipcRenderer.invoke('paper:sources'),
    search: (request) => ipcRenderer.invoke('paper:search', request || {}),
    download: (item) => ipcRenderer.invoke('paper:download', { item }),
    import: () => ipcRenderer.invoke('paper:import'),
    importPaths: (paths) => ipcRenderer.invoke('paper:importPaths', { paths }),
    favorite: (id, favorite) => ipcRenderer.invoke('paper:favorite', { id, favorite }),
    remove: (id) => ipcRenderer.invoke('paper:delete', { id }),
    reveal: (id) => ipcRenderer.invoke('paper:reveal', { id }),
    openLicense: (url) => ipcRenderer.invoke('paper:license:open', { url }),
    syncStatus: () => ipcRenderer.invoke('paper:sync:status'),
    chooseSyncFolder: () => ipcRenderer.invoke('paper:sync:choose'),
    clearSyncFolder: () => ipcRenderer.invoke('paper:sync:folder', { folder: null }),
    runSync: (direction) => ipcRenderer.invoke('paper:sync:run', { direction }),
    keyStatus: () => ipcRenderer.invoke('paper:key:status'),
    setKey: (key) => ipcRenderer.invoke('paper:key:set', { key }),
    removeKey: () => ipcRenderer.invoke('paper:key:remove'),
    onChanged: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('paper:changed', listener);
      return () => ipcRenderer.removeListener('paper:changed', listener);
    },
    onLibraryChanged: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('paper:library', listener);
      return () => ipcRenderer.removeListener('paper:library', listener);
    },
    onSync: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('paper:sync', listener);
      return () => ipcRenderer.removeListener('paper:sync', listener);
    }
  },
  // Wikipedia: search the encyclopedia and import an article into the library.
  // The renderer sends a query or a title only; main fetches the text, renders
  // the PDF and files it, and the renderer never names a path.
  wikipedia: {
    search: (params) => ipcRenderer.invoke('wikipedia:search', params || {}),
    article: (params) => ipcRenderer.invoke('wikipedia:article', params || {}),
    importArticle: (params) => ipcRenderer.invoke('wikipedia:import', params || {}),
    status: () => ipcRenderer.invoke('wikipedia:status')
  },

  // Discovery hub: search across arXiv and Anna's Archive, an embedded web
  // browser, the assistant and the parallel download queue. The renderer sends
  // addresses and card identities only; main resolves URLs, files and jobs.
  discoveryHub: {
    overview: () => ipcRenderer.invoke('discoveryHub:overview'),
    search: (params) => ipcRenderer.invoke('discoveryHub:search', params || {}),
    cancelSearch: (id) => ipcRenderer.invoke('discoveryHub:search:cancel', id),
    suggestions: (q) => ipcRenderer.invoke('discoveryHub:search:suggestions', q),
    history: () => ipcRenderer.invoke('discoveryHub:search:history'),
    clearHistory: () => ipcRenderer.invoke('discoveryHub:search:history:clear'),
    deleteHistory: (id) => ipcRenderer.invoke('discoveryHub:search:history:delete', id),
    savedSearches: () => ipcRenderer.invoke('discoveryHub:search:saved'),
    saveSearch: (entry) => ipcRenderer.invoke('discoveryHub:search:saved:save', entry || {}),
    deleteSavedSearch: (id) => ipcRenderer.invoke('discoveryHub:search:saved:delete', id),
    papers: (params) => ipcRenderer.invoke('discoveryHub:papers', params || {}),
    books: (params) => ipcRenderer.invoke('discoveryHub:books', params || {}),
    read: (url) => ipcRenderer.invoke('discoveryHub:read', url),
    assistantStatus: () => ipcRenderer.invoke('discoveryHub:assistant:status'),
    ask: (params) => ipcRenderer.invoke('discoveryHub:assistant:ask', params || {}),
    cancelAsk: (id) => ipcRenderer.invoke('discoveryHub:assistant:cancel', id),
    download: (items) => ipcRenderer.invoke('discoveryHub:download', { items: items || [] }),
    downloads: () => ipcRenderer.invoke('discoveryHub:downloads'),
    cancelDownload: (id) => ipcRenderer.invoke('discoveryHub:download:cancel', id),
    cancelAllDownloads: () => ipcRenderer.invoke('discoveryHub:download:cancelAll'),
    retryDownloads: () => ipcRenderer.invoke('discoveryHub:download:retry'),
    clearDownloads: () => ipcRenderer.invoke('discoveryHub:download:clear'),
    pauseDownloads: () => ipcRenderer.invoke('discoveryHub:download:pause'),
    resumeDownloads: () => ipcRenderer.invoke('discoveryHub:download:resume'),
    setConcurrency: (n) => ipcRenderer.invoke('discoveryHub:download:concurrency', n),
    updateSettings: (patch) => ipcRenderer.invoke('discoveryHub:settings:update', patch || {}),
    browse: {
      state: () => ipcRenderer.invoke('discoveryHub:browse:state'),
      navigate: (url) => ipcRenderer.invoke('discoveryHub:browse:navigate', url),
      bounds: (rect) => ipcRenderer.invoke('discoveryHub:browse:bounds', rect || {}),
      show: () => ipcRenderer.invoke('discoveryHub:browse:show'),
      hide: () => ipcRenderer.invoke('discoveryHub:browse:hide'),
      back: () => ipcRenderer.invoke('discoveryHub:browse:back'),
      forward: () => ipcRenderer.invoke('discoveryHub:browse:forward'),
      reload: () => ipcRenderer.invoke('discoveryHub:browse:reload'),
      stop: () => ipcRenderer.invoke('discoveryHub:browse:stop'),
      capture: () => ipcRenderer.invoke('discoveryHub:browse:capture'),
      close: () => ipcRenderer.invoke('discoveryHub:browse:close')
    },
    onDownloads: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('discovery:downloads', listener);
      return () => ipcRenderer.removeListener('discovery:downloads', listener);
    },
    onBrowse: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('discovery:browse', listener);
      return () => ipcRenderer.removeListener('discovery:browse', listener);
    },
    onAssistant: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('discovery:assistant', listener);
      return () => ipcRenderer.removeListener('discovery:assistant', listener);
    },
    onSearchProgress: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('discovery:search:progress', listener);
      return () => ipcRenderer.removeListener('discovery:search:progress', listener);
    }
  },
  // Unified Discovery Engine (additive). Channel names come from the shared
  // contract so main and renderer cannot drift. Never reuses an existing name.
  //
  // The channel names are copies, not a require: this script runs in the
  // sandboxed preload context, where `require` resolves only Electron and the
  // Node built-ins. A relative require here fails the whole preload and leaves
  // the window with no bridge at all. test/preload-sandbox.test.js keeps these
  // literals equal to main/discovery-unified/ipc-contract.js.
  unifiedDiscovery: (() => {
    const CHANNELS = {
      search: 'unified:search',
      cancel: 'unified:cancel',
      sources: 'unified:sources',
      status: 'unified:status',
      import: 'unified:import',
      recommendations: 'unified:recommendations',
      feedback: 'unified:feedback',
      graphBuild: 'unified:graph-build',
      graphExpand: 'unified:graph-expand',
      graphFilter: 'unified:graph-filter',
      settingsGet: 'unified:settings-get',
      settingsSet: 'unified:settings-set',
      history: 'unified:history'
    };
    const EVENT_CHANNEL = 'unified:event';
    const bridge = {};
    for (const [name, channel] of Object.entries(CHANNELS)) {
      bridge[name] = (params) => ipcRenderer.invoke(channel, params || {});
    }
    bridge.subscribe = (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on(EVENT_CHANNEL, listener);
      return () => ipcRenderer.removeListener(EVENT_CHANNEL, listener);
    };
    bridge.channels = CHANNELS;
    bridge.events = { channel: EVENT_CHANNEL };
    return bridge;
  })(),
  removeNote: (id) => ipcRenderer.invoke('notes:remove', id),
  notes: {
    list: (bookId) => ipcRenderer.invoke('notes:list', bookId),
    add: (bookId, page, content) => ipcRenderer.invoke('notes:add', bookId, page, content),
    remove: (id) => ipcRenderer.invoke('notes:remove', id)
  },

  // thumbnails: genuine first-page rendering, caching & persistence
  thumbnails: {
    // One batched request for everything a view needs, in priority order.
    request: (items, opts) => ipcRenderer.invoke('thumbnails:request', items, opts || {}),
    cancel: (group) => ipcRenderer.invoke('thumbnails:cancel', group),
    stats: () => ipcRenderer.invoke('thumbnails:stats'),
    prune: () => ipcRenderer.invoke('thumbnails:prune'),
    warmup: (opts) => ipcRenderer.invoke('thumbnails:warmup', opts || {}),
    getForBook: (id, opts) => ipcRenderer.invoke('thumbnails:getForBook', id, opts),
    getForFile: (filePath, opts) => ipcRenderer.invoke('thumbnails:getForFile', filePath, opts),
    getForRemote: (opts) => ipcRenderer.invoke('thumbnails:getForRemote', opts),
    invalidate: (target) => ipcRenderer.invoke('thumbnails:invalidate', target),
    onEvents: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('thumbnails:events', listener);
      return () => ipcRenderer.removeListener('thumbnails:events', listener);
    },
    // Per-item delivery: one message per thumbnail as it becomes ready.
    onItems: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('thumbnails:item', listener);
      return () => ipcRenderer.removeListener('thumbnails:item', listener);
    }
  },
  getThumbnailForBook: (id, opts) => ipcRenderer.invoke('thumbnails:getForBook', id, opts),
  getThumbnailForFile: (filePath, opts) => ipcRenderer.invoke('thumbnails:getForFile', filePath, opts),
  getThumbnailForRemote: (opts) => ipcRenderer.invoke('thumbnails:getForRemote', opts),

  annotations: {
    load: (bookId) => ipcRenderer.invoke('annotations:load', bookId),
    save: (bookId, list) => ipcRenderer.invoke('annotations:save', bookId, list),
    loadLayers: (bookId) => ipcRenderer.invoke('annotations:loadLayers', bookId),
    saveLayers: (bookId, state) => ipcRenderer.invoke('annotations:saveLayers', bookId, state),
    removeAll: (bookId) => ipcRenderer.invoke('annotations:removeAll', bookId),
    exportPdf: (bookId, list) => ipcRenderer.invoke('annotations:exportPdf', bookId, list)
  },

  // Text highlights: their own sidecar so drawing tools never touch them.
  highlights: {
    load: (bookId) => ipcRenderer.invoke('highlights:load', bookId),
    save: (bookId, list) => ipcRenderer.invoke('highlights:save', bookId, list),
    exportPdf: (bookId, list) => ipcRenderer.invoke('highlights:exportPdf', bookId, list)
  },

  editor: {
    open: (id) => ipcRenderer.invoke('editor:open', id),
    listPages: (id) => ipcRenderer.invoke('editor:listPages', id),
    rotate: (id, pages, deg) => ipcRenderer.invoke('editor:rotate', id, pages, deg),
    delete: (id, pages) => ipcRenderer.invoke('editor:delete', id, pages),
    reorder: (id, newOrder) => ipcRenderer.invoke('editor:reorder', id, newOrder),
    extract: (id, pages) => ipcRenderer.invoke('editor:extract', id, pages),
    merge: (id, otherId) => ipcRenderer.invoke('editor:merge', id, otherId),
    backup: (id) => ipcRenderer.invoke('editor:backup', id)
  },

  // backup, export, import & restore
  backup: {
    getSummary: () => ipcRenderer.invoke('backup:getSummary'),
    create: (options) => ipcRenderer.invoke('backup:create', options || {}),
    createQuick: (options) => ipcRenderer.invoke('backup:createQuick', options || {}),
    list: () => ipcRenderer.invoke('backup:list'),
    verify: (archivePath) => ipcRenderer.invoke('backup:verify', archivePath),
    delete: (archivePath) => ipcRenderer.invoke('backup:delete', archivePath),
    reveal: (archivePath) => ipcRenderer.invoke('backup:reveal', archivePath),
    selectArchive: () => ipcRenderer.invoke('backup:selectArchive'),
    inspect: (archivePath) => ipcRenderer.invoke('backup:inspect', archivePath),
    restore: (archivePath, options) => ipcRenderer.invoke('backup:restore', { archivePath, options: options || {} }),
    cancel: () => ipcRenderer.invoke('backup:cancel'),
    onProgress: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('backup:progress', listener);
      return () => ipcRenderer.removeListener('backup:progress', listener);
    },
    onRestoreProgress: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('restore:progress', listener);
      return () => ipcRenderer.removeListener('restore:progress', listener);
    }
  },

  // menu bridge
  onMenu: (handler) => {
    for (const ch of MENU_CHANNELS) {
      ipcRenderer.on(ch, (_e, payload) => handler(ch.replace('menu:', ''), payload));
    }
  },
  // The Window menu lists the open tabs, the way a document-based Mac app
  // does. The renderer is the only place that knows their names and order, so
  // it pushes a lightweight list and the menu is rebuilt from it.
  syncTabs: (list) => ipcRenderer.send('tabs:sync', Array.isArray(list) ? list : []),

  // Workspace (tab session) persistence. Writes are atomic in the main
  // process; the renderer decides when they are worth making.
  session: {
    load: () => ipcRenderer.invoke('session:load'),
    save: (payload) => ipcRenderer.invoke('session:save', payload),
    saveSync: (payload) => ipcRenderer.sendSync('session:saveSync', payload),
    snapshot: (payload, label) => ipcRenderer.invoke('session:snapshot', payload, label),
    snapshots: () => ipcRenderer.invoke('session:snapshots'),
    clear: () => ipcRenderer.invoke('session:clear'),
    path: () => ipcRenderer.invoke('session:path')
  },

  // Research workspace: named snapshots, collections, relationships, notes,
  // page history and cross-document search. All of it is durable in SQLite.
  workspace: {
    snapshots: (workspaceId) => ipcRenderer.invoke('workspace:snapshots', workspaceId),
    saveSnapshot: (payload) => ipcRenderer.invoke('workspace:snapshotSave', payload),
    getSnapshot: (id) => ipcRenderer.invoke('workspace:snapshotGet', id),
    deleteSnapshot: (id) => ipcRenderer.invoke('workspace:snapshotDelete', id)
  },
  collections: {
    list: (opts) => ipcRenderer.invoke('collections:list', opts || {}),
    create: (payload) => ipcRenderer.invoke('collections:create', payload),
    update: (id, patch) => ipcRenderer.invoke('collections:update', id, patch),
    remove: (id) => ipcRenderer.invoke('collections:delete', id),
    items: (id) => ipcRenderer.invoke('collections:items', id),
    books: (id, opts) => ipcRenderer.invoke('collections:books', id, opts || {}),
    addItem: (id, item) => ipcRenderer.invoke('collections:addItem', id, item),
    removeItem: (itemId) => ipcRenderer.invoke('collections:removeItem', itemId),
    forBook: (bookId) => ipcRenderer.invoke('collections:forBook', bookId),
    moveItem: (itemId, targetCollectionId) => ipcRenderer.invoke('collections:moveItem', itemId, targetCollectionId),
    search: (id, query) => ipcRenderer.invoke('collections:search', id, query),
    exportMetadata: (id, format) => ipcRenderer.invoke('collections:export', id, format),
    folders: () => ipcRenderer.invoke('collections:folders'),
    createFolder: (name) => ipcRenderer.invoke('collections:createFolder', name),
    setFolder: (collectionId, folderId) => ipcRenderer.invoke('collections:setFolder', collectionId, folderId),
    link: (id, parentId) => ipcRenderer.invoke('collections:link', id, parentId)
  },
  links: {
    list: (bookId) => ipcRenderer.invoke('links:list', bookId),
    add: (payload) => ipcRenderer.invoke('links:add', payload),
    remove: (id) => ipcRenderer.invoke('links:remove', id),
    suggest: (bookId, opts) => ipcRenderer.invoke('links:suggest', bookId, opts || {}),
    onChanged: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('links:changed', listener);
      return () => ipcRenderer.removeListener('links:changed', listener);
    }
  },
  researchNotes: {
    list: (opts) => ipcRenderer.invoke('researchNotes:list', opts || {}),
    get: (id) => ipcRenderer.invoke('researchNotes:get', id),
    create: (payload) => ipcRenderer.invoke('researchNotes:create', payload),
    update: (id, patch) => ipcRenderer.invoke('researchNotes:update', id, patch),
    remove: (id) => ipcRenderer.invoke('researchNotes:delete', id),
    search: (query, limit) => ipcRenderer.invoke('researchNotes:search', query, limit),
    export: (opts) => ipcRenderer.invoke('researchNotes:export', opts || {}),
    saveMarkdown: (opts) => ipcRenderer.invoke('researchNotes:saveMarkdown', opts || {})
  },
  history: {
    recordVisit: (payload) => ipcRenderer.invoke('history:recordVisit', payload),
    visits: (opts) => ipcRenderer.invoke('history:visits', opts || {}),
    recent: (limit) => ipcRenderer.invoke('history:recent', limit),
    events: (kind, limit) => ipcRenderer.invoke('history:events', kind, limit),
    recordEvent: (kind, payload) => ipcRenderer.invoke('history:recordEvent', kind, payload)
  },
  // One `search` namespace. The universal engine (main/search/) is additive:
  // it keeps its own sx_* tables beside the library schema, so the older
  // per-book cross-document search below is untouched and still used by the
  // reading surface. The reader's find bar and `library:search` never route
  // through here.
  search: {
    crossDocument: (query, opts) => ipcRenderer.invoke('search:crossDocument', query, opts || {}),
    indexStatus: (bookIds) => ipcRenderer.invoke('search:indexStatus', bookIds),
    query: (query, filters, options) => ipcRenderer.invoke('search:query', query, filters || {}, options || {}),
    suggest: (prefix, options) => ipcRenderer.invoke('search:suggest', prefix, options || {}),
    related: (docIds, options) => ipcRenderer.invoke('search:related', docIds || [], options || {}),
    history: (limit) => ipcRenderer.invoke('search:history', limit || 12),
    clearHistory: () => ipcRenderer.invoke('search:history:clear'),
    coverage: () => ipcRenderer.invoke('search:coverage'),
    diagnostics: () => ipcRenderer.invoke('search:diagnostics'),
    integrity: (options) => ipcRenderer.invoke('search:integrity', options || {}),
    indexDoc: (docId) => ipcRenderer.invoke('search:indexDoc', docId),
    removeDoc: (docId) => ipcRenderer.invoke('search:removeDoc', docId),
    reindexBook: (bookId) => ipcRenderer.invoke('search:reindexBook', bookId),
    indexAll: (options) => ipcRenderer.invoke('search:indexAll', options || {}),
    cancel: () => ipcRenderer.invoke('search:cancel'),
    rebuild: () => ipcRenderer.invoke('search:rebuild'),
    scanChanges: () => ipcRenderer.invoke('search:scanChanges'),
    watch: () => ipcRenderer.invoke('search:watch'),
    unwatch: () => ipcRenderer.invoke('search:unwatch'),
    weights: () => ipcRenderer.invoke('search:weights'),
    setWeights: (patch) => ipcRenderer.invoke('search:setWeights', patch || {}),
    setOcr: (patch) => ipcRenderer.invoke('search:setOcr', patch || {}),
    target: (docId) => ipcRenderer.invoke('search:target', docId),
    onProgress: (handler) => {
      const listener = (_event, payload) => handler(payload);
      ipcRenderer.on('search:indexProgress', listener);
      return () => ipcRenderer.removeListener('search:indexProgress', listener);
    },
    onIndexed: (handler) => {
      const listener = (_event, payload) => handler(payload);
      ipcRenderer.on('search:indexed', listener);
      return () => ipcRenderer.removeListener('search:indexed', listener);
    }
  },
  multiAi: {
    status: (bookIds) => ipcRenderer.invoke('ai:multi:status', bookIds),
    prepare: (bookIds, opts) => ipcRenderer.invoke('ai:multi:prepare', bookIds, opts || {}),
    create: (payload) => ipcRenderer.invoke('ai:multi:new', payload),
    ask: (payload) => ipcRenderer.invoke('ai:multi:ask', payload),
    cancel: (conversationId) => ipcRenderer.invoke('ai:multi:cancel', conversationId),
    history: (conversationId) => ipcRenderer.invoke('ai:multi:history', conversationId),
    clear: (conversationId) => ipcRenderer.invoke('ai:multi:clear', conversationId),
    list: () => ipcRenderer.invoke('ai:multi:list'),
    onEvent: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('ai:multi', listener);
      return () => ipcRenderer.removeListener('ai:multi', listener);
    }
  },
  /**
   * The knowledge graph.
   *
   * Every call returns `{ ok, ... }`; a failure is data, not a rejected promise,
   * so a graph surface can paint an honest error instead of an empty canvas. The
   * snapshot is filtered and bounded in the main process — the renderer never
   * receives the whole stored graph and then has to throw most of it away.
   */
  graph: {
    snapshot: (params) => ipcRenderer.invoke('graph:snapshot', params || {}),
    expand: (params) => ipcRenderer.invoke('graph:expand', params || {}),
    inspect: (nodeId) => ipcRenderer.invoke('graph:inspect', nodeId),
    search: (params) => ipcRenderer.invoke('graph:search', params || {}),
    link: (payload) => ipcRenderer.invoke('graph:link', payload || {}),
    suggest: (payload) => ipcRenderer.invoke('graph:suggest', payload || {}),
    confirm: (edgeId) => ipcRenderer.invoke('graph:confirm', edgeId),
    unlink: (edgeId) => ipcRenderer.invoke('graph:unlink', edgeId),
    pin: (params) => ipcRenderer.invoke('graph:pin', params || {}),
    state: () => ipcRenderer.invoke('graph:state:get'),
    saveState: (patch) => ipcRenderer.invoke('graph:state:set', patch || {}),
    layout: () => ipcRenderer.invoke('graph:layout:get'),
    saveLayout: (entries) => ipcRenderer.invoke('graph:layout:set', entries || []),
    clusters: (params) => ipcRenderer.invoke('graph:clusters', params || {}),
    stats: () => ipcRenderer.invoke('graph:stats'),
    rebuild: (params) => ipcRenderer.invoke('graph:rebuild', params || {}),
    vocabulary: () => ipcRenderer.invoke('graph:vocabulary'),
    onChange: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('graph:changed', listener);
      return () => ipcRenderer.removeListener('graph:changed', listener);
    }
  },

  // Personal Knowledge Intelligence. Read-only analytics plus the quiz that
  // writes its own intelligence_* rows.
  intelligence: {
    snapshot: (options) => ipcRenderer.invoke('intelligence:snapshot', options || {}),
    timeline: (options) => ipcRenderer.invoke('intelligence:timeline', options || {}),
    topics: (options) => ipcRenderer.invoke('intelligence:topics', options || {}),
    insights: (options) => ipcRenderer.invoke('intelligence:insights', options || {}),
    recommendations: (options) => ipcRenderer.invoke('intelligence:recommendations', options || {}),
    day: (day) => ipcRenderer.invoke('intelligence:day', day),
    graphSummary: (options) => ipcRenderer.invoke('intelligence:graphSummary', options || {}),
    invalidate: () => ipcRenderer.invoke('intelligence:invalidate'),
    stats: () => ipcRenderer.invoke('intelligence:stats'),
    quizOptions: () => ipcRenderer.invoke('intelligence:quiz:options'),
    quizCreate: (options) => ipcRenderer.invoke('intelligence:quiz:create', options || {}),
    quizNext: (sessionId) => ipcRenderer.invoke('intelligence:quiz:next', sessionId),
    quizAnswer: (payload) => ipcRenderer.invoke('intelligence:quiz:answer', payload || {}),
    quizSession: (sessionId) => ipcRenderer.invoke('intelligence:quiz:session', sessionId),
    quizHistory: (options) => ipcRenderer.invoke('intelligence:quiz:history', options || {}),
    export: (options) => ipcRenderer.invoke('intelligence:export', options || {})
  },

  // Batch 1 knowledge intelligence. Thin invoke wrappers only; all ranking and
  // evidence decisions stay in the main process. Additive bridge section.
  kintel: {
    status: () => ipcRenderer.invoke('kintel:status'),
    search: (query, options) => ipcRenderer.invoke('kintel:search:query', query, options || {}),
    interpret: (query, options) => ipcRenderer.invoke('kintel:search:interpret', query, options || {}),
    suggest: (prefix, options) => ipcRenderer.invoke('kintel:search:suggest', prefix, options || {}),
    explain: (result) => ipcRenderer.invoke('kintel:search:explain', result),
    searchHistory: (limit) => ipcRenderer.invoke('kintel:search:history', limit),
    clearSearchHistory: () => ipcRenderer.invoke('kintel:search:history:clear'),
    saveSearch: (record) => ipcRenderer.invoke('kintel:search:save', record || {}),
    savedSearches: () => ipcRenderer.invoke('kintel:search:saved'),
    removeSavedSearch: (id) => ipcRenderer.invoke('kintel:search:saved:remove', id),
    conceptsList: (options) => ipcRenderer.invoke('kintel:concepts:list', options || {}),
    conceptGet: (slug) => ipcRenderer.invoke('kintel:concepts:get', slug),
    conceptReview: (slug, options) => ipcRenderer.invoke('kintel:concepts:review', slug, options || {}),
    extractionStatus: (bookId) => ipcRenderer.invoke('kintel:extraction:status', bookId),
    extractionRun: (request) => ipcRenderer.invoke('kintel:extraction:run', request || {}),
    connectionsFor: (ref, options) => ipcRenderer.invoke('kintel:connections:for', ref, options || {}),
    connectionsRelated: (ref, options) => ipcRenderer.invoke('kintel:connections:related', ref, options || {}),
    connectionsList: (options) => ipcRenderer.invoke('kintel:connections:list', options || {}),
    connectionAdd: (record) => ipcRenderer.invoke('kintel:connections:add', record || {}),
    connectionRemove: (id) => ipcRenderer.invoke('kintel:connections:remove', id),
    gapsDetect: (target, options) => ipcRenderer.invoke('kintel:gaps:detect', target, options || {}),
    gapsMastery: (conceptId, state, evidence) => ipcRenderer.invoke('kintel:gaps:mastery', conceptId, state, evidence || []),
    serendipityDiscover: (options) => ipcRenderer.invoke('kintel:serendipity:discover', options || {}),
    serendipityFeedback: (record) => ipcRenderer.invoke('kintel:serendipity:feedback', record || {}),
    timelinePersonal: (options) => ipcRenderer.invoke('kintel:timeline:personal', options || {}),
    timelineSubject: (subject, options) => ipcRenderer.invoke('kintel:timeline:subject', subject, options || {}),
    pathwaysAlternatives: (topic, options) => ipcRenderer.invoke('kintel:pathways:alternatives', topic, options || {}),
    pathwaysValidate: (options) => ipcRenderer.invoke('kintel:pathways:validate', options || {}),
    pathwayAdd: (record) => ipcRenderer.invoke('kintel:pathways:add', record || {}),
    recommendationsFor: (options) => ipcRenderer.invoke('kintel:recommendations:for', options || {}),
    jobsEnqueue: (record) => ipcRenderer.invoke('kintel:jobs:enqueue', record || {}),
    jobsRun: (options) => ipcRenderer.invoke('kintel:jobs:run', options || {}),
    jobsStatus: () => ipcRenderer.invoke('kintel:jobs:status'),
    jobsCancel: (key) => ipcRenderer.invoke('kintel:jobs:cancel', key),
    onEvent: (handler) => {
      const listener = (_e, event) => handler(event);
      ipcRenderer.on('kintel:event', listener);
      return () => ipcRenderer.removeListener('kintel:event', listener);
    }
  },

  // Batch 6 personal knowledge. Thin invoke wrappers only: every decision,
  // ranking and provenance check happens in the main-process engines. The
  // namespace is `pk:` so it cannot collide with any earlier feature.
  pk: {
    status: () => ipcRenderer.invoke('pk:status'),
    dashboard: (params) => ipcRenderer.invoke('pk:dashboard', params || {}),

    graphSnapshot: (params) => ipcRenderer.invoke('pk:graph:snapshot', params || {}),
    graphExpand: (params) => ipcRenderer.invoke('pk:graph:expand', params || {}),
    graphInspect: (params) => ipcRenderer.invoke('pk:graph:inspect', params || {}),
    graphSearch: (params) => ipcRenderer.invoke('pk:graph:search', params || {}),
    graphLink: (params) => ipcRenderer.invoke('pk:graph:link', params || {}),
    graphSuggest: (params) => ipcRenderer.invoke('pk:graph:suggest', params || {}),
    graphConfirm: (params) => ipcRenderer.invoke('pk:graph:confirm', params || {}),
    graphUnlink: (params) => ipcRenderer.invoke('pk:graph:unlink', params || {}),
    graphHistory: (params) => ipcRenderer.invoke('pk:graph:history', params || {}),
    graphClusters: (params) => ipcRenderer.invoke('pk:graph:clusters', params || {}),
    graphLayout: (params) => ipcRenderer.invoke('pk:graph:layout', params || {}),
    graphLayoutSave: (params) => ipcRenderer.invoke('pk:graph:layout:save', params || {}),

    profileGet: (params) => ipcRenderer.invoke('pk:profile:get', params || {}),
    profileRefresh: (params) => ipcRenderer.invoke('pk:profile:refresh', params || {}),
    profileEdit: (params) => ipcRenderer.invoke('pk:profile:edit', params || {}),
    profileExclude: (params) => ipcRenderer.invoke('pk:profile:exclude', params || {}),
    profileSignals: (params) => ipcRenderer.invoke('pk:profile:signals', params || {}),

    ideasList: (params) => ipcRenderer.invoke('pk:ideas:list', params || {}),
    ideasGet: (params) => ipcRenderer.invoke('pk:ideas:get', params || {}),
    ideasSave: (params) => ipcRenderer.invoke('pk:ideas:save', params || {}),
    ideasRemove: (params) => ipcRenderer.invoke('pk:ideas:remove', params || {}),
    ideasConnect: (params) => ipcRenderer.invoke('pk:ideas:connect', params || {}),
    ideasSuggest: (params) => ipcRenderer.invoke('pk:ideas:suggest', params || {}),

    timelineGet: (params) => ipcRenderer.invoke('pk:timeline:get', params || {}),
    timelinePoint: (params) => ipcRenderer.invoke('pk:timeline:point', params || {}),

    assistantAsk: (params) => ipcRenderer.invoke('pk:assistant:ask', params || {}),
    assistantHistory: (params) => ipcRenderer.invoke('pk:assistant:history', params || {}),
    assistantConversations: (params) => ipcRenderer.invoke('pk:assistant:conversations', params || {}),
    assistantClear: (params) => ipcRenderer.invoke('pk:assistant:clear', params || {}),

    recallList: (params) => ipcRenderer.invoke('pk:recall:list', params || {}),
    recallDismiss: (params) => ipcRenderer.invoke('pk:recall:dismiss', params || {}),
    recallSnooze: (params) => ipcRenderer.invoke('pk:recall:snooze', params || {}),
    recallSave: (params) => ipcRenderer.invoke('pk:recall:save', params || {}),
    recallSettings: (params) => ipcRenderer.invoke('pk:recall:settings', params || {}),

    projectsList: (params) => ipcRenderer.invoke('pk:projects:list', params || {}),
    projectsGet: (params) => ipcRenderer.invoke('pk:projects:get', params || {}),
    projectsSave: (params) => ipcRenderer.invoke('pk:projects:save', params || {}),
    projectsRemove: (params) => ipcRenderer.invoke('pk:projects:remove', params || {}),
    projectsLink: (params) => ipcRenderer.invoke('pk:projects:link', params || {}),
    projectsReport: (params) => ipcRenderer.invoke('pk:projects:report', params || {}),

    evidenceRecord: (params) => ipcRenderer.invoke('pk:evidence:record', params || {}),
    evidenceClaims: (params) => ipcRenderer.invoke('pk:evidence:claims', params || {}),
    evidenceTrace: (params) => ipcRenderer.invoke('pk:evidence:trace', params || {}),
    evidenceVerify: (params) => ipcRenderer.invoke('pk:evidence:verify', params || {}),

    gapsList: (params) => ipcRenderer.invoke('pk:gaps:list', params || {}),
    gapsRefresh: (params) => ipcRenderer.invoke('pk:gaps:refresh', params || {}),

    connectionsList: (params) => ipcRenderer.invoke('pk:connections:list', params || {}),
    connectionsRefresh: (params) => ipcRenderer.invoke('pk:connections:refresh', params || {}),
    connectionsExplain: (params) => ipcRenderer.invoke('pk:connections:explain', params || {}),

    privacySettings: (params) => ipcRenderer.invoke('pk:privacy:settings', params || {}),
    privacyUpdate: (params) => ipcRenderer.invoke('pk:privacy:update', params || {}),
    privacyExport: (params) => ipcRenderer.invoke('pk:privacy:export', params || {}),
    privacyClear: (params) => ipcRenderer.invoke('pk:privacy:clear', params || {}),
    privacyAudit: (params) => ipcRenderer.invoke('pk:privacy:audit', params || {}),

    jobsStatus: () => ipcRenderer.invoke('pk:jobs:status'),

    onEvent: (handler) => {
      const listener = (_e, event) => handler(event);
      ipcRenderer.on('pk:event', listener);
      return () => ipcRenderer.removeListener('pk:event', listener);
    }
  },

  // main -> renderer notification that the window entered/left full screen
  onFullScreen: (handler) => {
    ipcRenderer.on('window:fullscreen', (_e, isFull) => handler(!!isFull));
  },
  windowControl: (action) => ipcRenderer.invoke('window:control', action),

  // --- agent access (MCP) ---
  // The status, connection details and policy of the Model Context Protocol
  // surface an external coding agent connects to. Permission changes and token
  // rotation originate here, in the window; an agent can never grant itself
  // more than the operator already allowed.
  mcp: {
    status: () => ipcRenderer.invoke('mcp:status'),
    connection: () => ipcRenderer.invoke('mcp:connection'),
    config: () => ipcRenderer.invoke('mcp:config'),
    setConfig: (patch) => ipcRenderer.invoke('mcp:setConfig', patch || {}),
    setPermissions: (permissions) => ipcRenderer.invoke('mcp:setPermissions', permissions || {}),
    rotateToken: () => ipcRenderer.invoke('mcp:rotateToken'),
    operations: (options) => ipcRenderer.invoke('mcp:operations', options || {}),
    operationLogFile: () => ipcRenderer.invoke('mcp:operationLogFile'),
    connectionFile: () => ipcRenderer.invoke('mcp:connectionFile'),
    start: () => ipcRenderer.invoke('mcp:start'),
    stop: () => ipcRenderer.invoke('mcp:stop')
  },

  // --- reading intelligence ---
  // One namespace for real reading activity: sessions, page dwell, durable
  // progress, annotations observed while reading, goals and milestones. The
  // dashboard and any other feature read from here instead of the tables.
  reading: {
    startSession: (payload) => ipcRenderer.invoke('reading:startSession', payload || {}),
    beat: (payload) => ipcRenderer.invoke('reading:beat', payload || {}),
    page: (payload) => ipcRenderer.invoke('reading:page', payload || {}),
    endSession: (payload) => ipcRenderer.invoke('reading:endSession', payload || {}),
    closeAll: (reason) => ipcRenderer.invoke('reading:closeAll', reason),
    recover: () => ipcRenderer.invoke('reading:recover'),
    annotation: (payload) => ipcRenderer.invoke('reading:annotation', payload || {}),
    syncAnnotations: (payload) => ipcRenderer.invoke('reading:syncAnnotations', payload || {}),
    summary: (bookId) => ipcRenderer.invoke('reading:summary', bookId),
    documentState: (bookId) => ipcRenderer.invoke('reading:document:state', bookId),
    documents: (opts) => ipcRenderer.invoke('reading:documents', opts || {}),
    setProgress: (payload) => ipcRenderer.invoke('reading:setProgress', payload || {}),
    sessions: (opts) => ipcRenderer.invoke('reading:sessions', opts || {}),
    daily: (opts) => ipcRenderer.invoke('reading:daily', opts || {}),
    timeline: (opts) => ipcRenderer.invoke('reading:timeline', opts || {}),
    stats: (opts) => ipcRenderer.invoke('reading:stats', opts || {}),
    pages: (bookId, opts) => ipcRenderer.invoke('reading:pages', bookId, opts || {}),
    highlights: (opts) => ipcRenderer.invoke('reading:highlights', opts || {}),
    goals: {
      list: () => ipcRenderer.invoke('reading:goals:list'),
      all: () => ipcRenderer.invoke('reading:goals'),
      save: (payload) => ipcRenderer.invoke('reading:goals:save', payload || {}),
      remove: (id) => ipcRenderer.invoke('reading:goals:delete', id)
    },
    milestones: (opts) => ipcRenderer.invoke('reading:milestones', opts || {}),
    checkMilestones: () => ipcRenderer.invoke('reading:milestones:check'),
    settings: {
      get: () => ipcRenderer.invoke('reading:settings:get'),
      update: (patch) => ipcRenderer.invoke('reading:settings:update', patch || {})
    },
    prune: (opts) => ipcRenderer.invoke('reading:prune', opts || {}),
    diagnostics: (bookId) => ipcRenderer.invoke('reading:diagnostics', bookId),
    onChanged: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('reading:changed', listener);
      return () => ipcRenderer.removeListener('reading:changed', listener);
    },
    onSettings: (handler) => {
      const listener = (_e, settings) => handler(settings);
      ipcRenderer.on('reading:settings', listener);
      return () => ipcRenderer.removeListener('reading:settings', listener);
    }
  },

  // --- Learn: courses, learning folders and their progress ---
  // References library books by id. `openBook` is deliberately absent: the
  // renderer opens a course book through the existing Reader/tab path, so the
  // PDF reader and its page-turn engine are never duplicated.
  learn: {
    dashboard: () => ipcRenderer.invoke('learn:dashboard'),
    categories: {
      list: () => ipcRenderer.invoke('learn:categories:list'),
      create: (input) => ipcRenderer.invoke('learn:categories:create', input || {}),
      update: (id, patch) => ipcRenderer.invoke('learn:categories:update', id, patch || {}),
      remove: (id) => ipcRenderer.invoke('learn:categories:delete', id),
      reorder: (ids) => ipcRenderer.invoke('learn:categories:reorder', ids || []),
      books: (id) => ipcRenderer.invoke('learn:categories:books', id),
      addBooks: (id, bookIds) => ipcRenderer.invoke('learn:categories:addBooks', id, bookIds || []),
      removeBook: (id, bookId) => ipcRenderer.invoke('learn:categories:removeBook', id, bookId)
    },
    folders: {
      list: () => ipcRenderer.invoke('learn:folders:list'),
      get: (id) => ipcRenderer.invoke('learn:folders:get', id),
      create: (input) => ipcRenderer.invoke('learn:folders:create', input || {}),
      update: (id, patch) => ipcRenderer.invoke('learn:folders:update', id, patch || {}),
      remove: (id) => ipcRenderer.invoke('learn:folders:delete', id),
      reorder: (ids, parentId) => ipcRenderer.invoke('learn:folders:reorder', ids || [], parentId),
      books: (id, opts) => ipcRenderer.invoke('learn:folders:books', id, opts || {}),
      addBooks: (id, bookIds) => ipcRenderer.invoke('learn:folders:addBooks', id, bookIds || []),
      removeBook: (id, bookId) => ipcRenderer.invoke('learn:folders:removeBook', id, bookId),
      moveBook: (bookId, fromId, toId) => ipcRenderer.invoke('learn:folders:moveBook', bookId, fromId, toId),
      reorderBooks: (id, ids) => ipcRenderer.invoke('learn:folders:reorderBooks', id, ids || [])
    },
    courses: {
      list: () => ipcRenderer.invoke('learn:courses:list'),
      get: (id) => ipcRenderer.invoke('learn:courses:get', id),
      create: (input) => ipcRenderer.invoke('learn:courses:create', input || {}),
      update: (id, patch) => ipcRenderer.invoke('learn:courses:update', id, patch || {}),
      remove: (id) => ipcRenderer.invoke('learn:courses:delete', id),
      reorder: (ids) => ipcRenderer.invoke('learn:courses:reorder', ids || []),
      addBooks: (id, bookIds, options) => ipcRenderer.invoke('learn:courses:addBooks', id, bookIds || [], options || {}),
      removeBook: (id, bookId) => ipcRenderer.invoke('learn:courses:removeBook', id, bookId),
      setSection: (id, bookId, section) => ipcRenderer.invoke('learn:courses:setSection', id, bookId, section),
      reorderBooks: (id, ids) => ipcRenderer.invoke('learn:courses:reorderBooks', id, ids || [])
    },
    progress: {
      get: (scopeType, scopeId, bookId) => ipcRenderer.invoke('learn:progress:get', scopeType, scopeId, bookId),
      summary: (scopeType, scopeId) => ipcRenderer.invoke('learn:progress:summary', scopeType, scopeId),
      setBookCompleted: (scopeType, scopeId, bookId, completed) =>
        ipcRenderer.invoke('learn:progress:setBookCompleted', scopeType, scopeId, bookId, completed !== false)
    },
    touch: (scopeType, scopeId) => ipcRenderer.invoke('learn:touch', scopeType, scopeId),
    covers: {
      pick: () => ipcRenderer.invoke('learn:covers:pick'),
      dir: () => ipcRenderer.invoke('learn:coversDir')
    },
    exportData: (options) => ipcRenderer.invoke('learn:exportData', options || { scope: 'all' }),
    exportFile: (options) => ipcRenderer.invoke('learn:exportFile', options || { scope: 'all' }),
    importFile: (options) => ipcRenderer.invoke('learn:importFile', options || {}),
    importData: (bundle, options) => ipcRenderer.invoke('learn:importData', bundle, options || {}),
    validateData: (bundle) => ipcRenderer.invoke('learn:validateData', bundle),
    onChanged: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('learn:changed', listener);
      return () => ipcRenderer.removeListener('learn:changed', listener);
    }
  },

  // --- Batch 3 advanced learning (72 channels) ---
  // Additive sibling of `learn`. The renderer feature-detects this object so an
  // older preload simply leaves the existing Learn surface in place.
  learn3: (() => {
    const m = (channel) => (...args) => call3(channel, ...args);
    const obj = (prefix, names) => {
      const out = {};
      for (const [key, channel] of Object.entries(names)) out[key] = m(`${prefix}:${channel}`);
      return out;
    };
    return {
      dashboard: m('learn3:dashboard'),
      settings: {
        get: m('learn3:settings:get'),
        update: (patch) => call3('learn3:settings:update', patch || {})
      },
      courses: obj('learn3:courses', {
        generate: 'generate', get: 'get', list: 'list', update: 'update', delete: 'delete',
        version: 'version', restore: 'restore', addModule: 'addModule', updateModule: 'updateModule',
        reorderModules: 'reorderModules', addChapter: 'addChapter', updateChapter: 'updateChapter',
        reorderChapters: 'reorderChapters'
      }),
      concepts: obj('learn3:concepts', {
        list: 'list', get: 'get', update: 'update', state: 'state', prereqs: 'prereqs', next: 'next',
        mastery: 'mastery', setMastery: 'setMastery', graph: 'graph'
      }),
      grounding: obj('learn3:grounding', { search: 'search', sources: 'sources', passage: 'passage' }),
      recall: {
        ...obj('learn3:recall', {
          generate: 'generate', list: 'list', update: 'update', delete: 'delete', create: 'create'
        }),
        deck: obj('learn3:recall', {
          create: 'deck:create', list: 'deck:list', export: 'deck:export'
        })
      },
      review: obj('learn3:review', {
        queue: 'queue', due: 'due', submit: 'submit', calendar: 'calendar',
        overdue: 'overdue', stats: 'stats', configure: 'configure'
      }),
      exam: obj('learn3:exam', { generate: 'generate', start: 'start', submit: 'submit', result: 'result', history: 'history' }),
      tutor: obj('learn3:tutor', { message: 'message', mode: 'mode', reset: 'reset', history: 'history' }),
      visualize: obj('learn3:visualize', { list: 'list', create: 'create', update: 'update', render: 'render' }),
      formula: obj('learn3:formula', { list: 'list', get: 'get', search: 'search', evaluate: 'evaluate', create: 'create', save: 'save' }),
      roadmap: obj('learn3:roadmap', {
        get: 'get', update: 'update', addNode: 'addNode', addEdge: 'addEdge', move: 'move',
        reorder: 'reorder', milestone: 'milestone', progress: 'progress'
      }),
      analytics: obj('learn3:analytics', { summary: 'summary', events: 'events' }),
      onChanged: (handler) => {
        const listener = (_e, payload) => handler(payload);
        ipcRenderer.on('learn3:changed', listener);
        return () => ipcRenderer.removeListener('learn3:changed', listener);
      }
    };
  })(),

  // Academy: curated university video courses, collections, learning paths,
  // study analytics, repo sync, cross-links, and AI study bridge.
  academy: (() => {
    const getSnapshot = () => ipcRenderer.invoke('academy:snapshot');
    const listCourses = (filters) => ipcRenderer.invoke('academy:courses:list', filters || {});
    const getCourse = (courseId) => ipcRenderer.invoke('academy:course:get', courseId);
    const createCourse = (input) => ipcRenderer.invoke('academy:course:create', input || {});
    const updateCourse = (courseId, patch) => ipcRenderer.invoke('academy:course:update', courseId, patch || {});
    const deleteCourse = (courseId) => ipcRenderer.invoke('academy:course:delete', courseId);
    const toggleBookmark = (courseId) => ipcRenderer.invoke('academy:course:bookmark', courseId);
    const recordView = (courseId, lessonId) => ipcRenderer.invoke('academy:course:view', courseId, lessonId);
    const saveNote = (courseId, noteText) => ipcRenderer.invoke('academy:course:note', courseId, noteText);
    const getPreferences = () => ipcRenderer.invoke('academy:getPreferences');
    const setPreferences = (patch) => ipcRenderer.invoke('academy:setPreferences', patch || {});
    const toggleLessonComplete = (courseId, lessonId, completed) =>
      ipcRenderer.invoke('academy:lesson:toggle', courseId, lessonId, completed);
    const updateVideoPosition = (courseId, lessonId, positionSeconds, durationSeconds) =>
      ipcRenderer.invoke('academy:lesson:position', courseId, lessonId, positionSeconds, durationSeconds);
    const recordStudyTime = (courseId, lessonId, deltaSeconds) =>
      ipcRenderer.invoke('academy:recordStudyTime', courseId, lessonId, deltaSeconds);
    const saveLessonNote = (courseId, lessonId, note) =>
      ipcRenderer.invoke('academy:saveLessonNote', courseId, lessonId, note);
    const getLessonNotes = (courseId) => ipcRenderer.invoke('academy:getLessonNotes', courseId);
    const getAnalytics = (weeks) => ipcRenderer.invoke('academy:analytics', weeks);
    const setWeeklyGoal = (goal) => ipcRenderer.invoke('academy:goal:set', goal);
    const listCollections = () => ipcRenderer.invoke('academy:collections:list');
    const createCollection = (input) => ipcRenderer.invoke('academy:collections:create', input || {});
    const updateCollection = (id, patch) => ipcRenderer.invoke('academy:collections:update', id, patch || {});
    const deleteCollection = (id) => ipcRenderer.invoke('academy:collections:delete', id);
    const toggleCourseInCollection = (collectionId, courseId) =>
      ipcRenderer.invoke('academy:collections:toggleCourse', collectionId, courseId);
    const listLearningPaths = () => ipcRenderer.invoke('academy:paths:list');
    const syncRepositories = () => ipcRenderer.invoke('academy:sync');
    const exportCollections = (options) => ipcRenderer.invoke('academy:export', options || {});
    const exportFile = (options) => ipcRenderer.invoke('academy:exportFile', options || {});
    const importCollections = (rawInput, mode) => ipcRenderer.invoke('academy:import', rawInput, mode);
    const validateImport = (rawInput) => ipcRenderer.invoke('academy:validateImport', rawInput);
    const migrateLocalStorage = (payload) => ipcRenderer.invoke('academy:migrateLocalStorage', payload || {});
    const exportFullBackup = (options) => ipcRenderer.invoke('academy:exportFullBackup', options || {});
    const importFullBackup = (rawInput, mode) => ipcRenderer.invoke('academy:importFullBackup', rawInput, mode);
    const listLinks = (filter) => ipcRenderer.invoke('academy:links:list', filter || {});
    const createLink = (input) => ipcRenderer.invoke('academy:links:create', input || {});
    const updateLink = (id, patch) => ipcRenderer.invoke('academy:links:update', id, patch || {});
    const deleteLink = (id) => ipcRenderer.invoke('academy:links:delete', id);
    const linksForCourse = (courseId, lessonId) => ipcRenderer.invoke('academy:links:forCourse', courseId, lessonId);
    const linksForTarget = (targetType, targetId) => ipcRenderer.invoke('academy:links:forTarget', targetType, targetId);
    const aiStatus = () => ipcRenderer.invoke('academy:ai:status');
    const explainCourse = (courseId, question) => ipcRenderer.invoke('academy:ai:explainCourse', courseId, question);
    const summarizeLecture = (courseId, lessonId) => ipcRenderer.invoke('academy:ai:summarizeLecture', courseId, lessonId);
    const simplifyConcept = (courseId, concept) => ipcRenderer.invoke('academy:ai:simplifyConcept', courseId, concept);
    const generateQuestions = (courseId, lessonId, count) =>
      ipcRenderer.invoke('academy:ai:generateQuestions', courseId, lessonId, count);
    const generateFlashcards = (courseId, lessonId, count) =>
      ipcRenderer.invoke('academy:ai:generateFlashcards', courseId, lessonId, count);
    const generateRevisionNotes = (courseId, lessonId) =>
      ipcRenderer.invoke('academy:ai:generateRevisionNotes', courseId, lessonId);
    const recommendPrerequisites = (courseId) => ipcRenderer.invoke('academy:ai:recommendPrerequisites', courseId);
    const crossReferencePdfs = (courseId, lessonId) =>
      ipcRenderer.invoke('academy:ai:crossReferencePdfs', courseId, lessonId);
    const generateStudyPlan = (courseId, hoursPerWeek) =>
      ipcRenderer.invoke('academy:ai:generateStudyPlan', courseId, hoursPerWeek);
    const identifyLearningGaps = (courseId) => ipcRenderer.invoke('academy:ai:identifyLearningGaps', courseId);

    return {
      snapshot: getSnapshot,
      getSnapshot,
      getStateSnapshot: getSnapshot,
      listCourses,
      getCourse,
      createCourse,
      updateCourse,
      deleteCourse,
      toggleBookmark,
      recordView,
      saveNote,
      getPreferences,
      setPreferences,
      toggleLessonComplete,
      updateVideoPosition,
      recordStudyTime,
      saveLessonNote,
      getLessonNotes,
      getAnalytics,
      setWeeklyGoal,
      listCollections,
      createCollection,
      updateCollection,
      deleteCollection,
      toggleCourseInCollection,
      listLearningPaths,
      sync: syncRepositories,
      syncRepositories,
      exportCollections,
      exportFile,
      importCollections,
      validateImport,
      migrateLocalStorage,
      exportFullBackup,
      importFullBackup,
      listLinks,
      createLink,
      addLink: createLink,
      updateLink,
      deleteLink,
      getLinks: linksForCourse,
      getLinksForCourse: linksForCourse,
      linksForCourse,
      linksForTarget,
      getCoursesForTarget: linksForTarget,
      aiStatus,
      explainCourse,
      summarizeLecture,
      simplifyConcept,
      generateQuestions,
      generateFlashcards,
      generateRevisionNotes,
      recommendPrerequisites,
      crossReferencePdfs,
      generateStudyPlan,
      identifyLearningGaps,
      courses: {
        list: listCourses,
        get: getCourse,
        create: createCourse,
        update: updateCourse,
        delete: deleteCourse,
        bookmark: toggleBookmark,
        view: recordView,
        note: saveNote,
        saveNote
      },
      course: {
        get: getCourse,
        saveNote
      },
      collections: {
        list: listCollections,
        create: createCollection,
        update: updateCollection,
        delete: deleteCollection,
        toggleCourse: toggleCourseInCollection
      },
      links: {
        list: listLinks,
        create: createLink,
        update: updateLink,
        delete: deleteLink,
        forCourse: linksForCourse,
        forTarget: linksForTarget
      },
      ai: {
        status: aiStatus,
        explainCourse,
        summarizeLecture,
        simplifyConcept,
        generateQuestions,
        generateFlashcards,
        generateRevisionNotes,
        recommendPrerequisites,
        crossReferencePdfs,
        generateStudyPlan,
        identifyLearningGaps
      },
      onChanged: (cb) => {
        if (typeof cb !== 'function') return () => {};
        const listener = (_e, payload) => cb(payload);
        ipcRenderer.on('academy:changed', listener);
        return () => ipcRenderer.removeListener('academy:changed', listener);
      }
    };
  })(),

  // Research Librarian. Background classification, metadata, relationships and
  // recommendations. Every mutation is a review action on a proposal the main
  // process already holds; the renderer never submits a classification to be
  // stored. Long work is observed through `onProgress` and `onBook`.
  librarian: {
    status: () => ipcRenderer.invoke('librarian:status'),
    overview: () => ipcRenderer.invoke('librarian:overview'),
    getSettings: () => ipcRenderer.invoke('librarian:settings:get'),
    updateSettings: (patch) => ipcRenderer.invoke('librarian:settings:update', patch || {}),
    providers: () => ipcRenderer.invoke('librarian:providers'),
    books: (options) => ipcRenderer.invoke('librarian:books:list', options || {}),
    book: (bookId) => ipcRenderer.invoke('librarian:books:get', bookId),
    analyze: (bookId, options) => ipcRenderer.invoke('librarian:books:analyze', bookId, options || {}),
    analyzeAll: (options) => ipcRenderer.invoke('librarian:books:analyze-all', options || {}),
    cancel: (bookId) => ipcRenderer.invoke('librarian:books:cancel', bookId),
    cancelAll: () => ipcRenderer.invoke('librarian:books:cancel-all'),
    decisions: (options) => ipcRenderer.invoke('librarian:decisions:list', options || {}),
    decide: (payload) => ipcRenderer.invoke('librarian:decisions:decide', payload || {}),
    reclassify: (bookId, patch) => ipcRenderer.invoke('librarian:books:reclassify', bookId, patch || {}),
    mergeCategories: (payload) => ipcRenderer.invoke('librarian:categories:merge', payload || {}),
    edges: (options) => ipcRenderer.invoke('librarian:edges:list', options || {}),
    decideEdge: (payload) => ipcRenderer.invoke('librarian:edges:decide', payload || {}),
    createEdge: (payload) => ipcRenderer.invoke('librarian:edges:create', payload || {}),
    graphAround: (options) => ipcRenderer.invoke('librarian:graph:around', options || {}),
    graphPending: (options) => ipcRenderer.invoke('librarian:graph:pending', options || {}),
    projectGraph: (options) => ipcRenderer.invoke('librarian:graph:project', options || {}),
    recommendations: (options) => ipcRenderer.invoke('librarian:recommendations:list', options || {}),
    setRecommendationStatus: (payload) => ipcRenderer.invoke('librarian:recommendations:status', payload || {}),
    interests: () => ipcRenderer.invoke('librarian:interests:list'),
    recomputeInterests: (options) => ipcRenderer.invoke('librarian:interests:recompute', options || {}),
    usage: (options) => ipcRenderer.invoke('librarian:usage', options || {}),
    events: (options) => ipcRenderer.invoke('librarian:events', options || {}),
    disclosure: () => ipcRenderer.invoke('librarian:disclosure'),
    onBook: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('librarian:book', listener);
      return () => ipcRenderer.removeListener('librarian:book', listener);
    },
    onProgress: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('librarian:progress', listener);
      return () => ipcRenderer.removeListener('librarian:progress', listener);
    },
    onQueue: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('librarian:queue', listener);
      return () => ipcRenderer.removeListener('librarian:queue', listener);
    },
    onSettings: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('librarian:settings', listener);
      return () => ipcRenderer.removeListener('librarian:settings', listener);
    },
    onEdge: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('librarian:edge', listener);
      return () => ipcRenderer.removeListener('librarian:edge', listener);
    },
    onInterests: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('librarian:interests', listener);
      return () => ipcRenderer.removeListener('librarian:interests', listener);
    },
    onRecommendations: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('librarian:recommendations', listener);
      return () => ipcRenderer.removeListener('librarian:recommendations', listener);
    }
  },

  // Research Ingest. `start` returns a session id immediately and progress
  // arrives on `onEvent`; every read below is resolved in the main process from
  // its own data, so a payload the renderer invented cannot become a library
  // row. The channel names are the ones `main/ingest/contracts.js` declares.
  ingest: {
    status: () => ipcRenderer.invoke('ingest:status'),
    getSettings: () => ipcRenderer.invoke('ingest:settings:get'),
    updateSettings: (patch) => ipcRenderer.invoke('ingest:settings:update', patch),
    describeSettings: () => ipcRenderer.invoke('ingest:settings:describe'),
    start: (request) => ipcRenderer.invoke('ingest:start', request),
    cancel: (sessionId) => ipcRenderer.invoke('ingest:cancel', sessionId),
    pause: (sessionId) => ipcRenderer.invoke('ingest:pause', sessionId),
    resume: (sessionId) => ipcRenderer.invoke('ingest:resume', sessionId),
    retry: (sessionId) => ipcRenderer.invoke('ingest:retry', sessionId),
    session: (sessionId) => ipcRenderer.invoke('ingest:session', sessionId),
    sessions: () => ipcRenderer.invoke('ingest:sessions'),
    documents: (sessionId) => ipcRenderer.invoke('ingest:documents', sessionId),
    document: (documentId) => ipcRenderer.invoke('ingest:document', documentId),
    // `ingest:collections`, `ingest:destination`, `ingest:reading-order:recompute`
    // and `ingest:progress` are declared in `main/ingest/contracts.js` but the
    // bridge never registers them, so they are not exposed here: an exposed
    // channel with no handler rejects at runtime instead of returning a value.
    order: (sessionId) => ipcRenderer.invoke('ingest:reading-order', sessionId),
    queue: (options) => ipcRenderer.invoke('ingest:queue', options),
    updateQueue: (itemId, patch) => ipcRenderer.invoke('ingest:queue:update', itemId, patch),
    reorderQueue: (ids) => ipcRenderer.invoke('ingest:queue:reorder', ids),
    skipQueue: (itemId) => ipcRenderer.invoke('ingest:queue:skip', itemId),
    noteQueue: (itemId, note) => ipcRenderer.invoke('ingest:queue:note', itemId, note),
    continueQueue: (itemId) => ipcRenderer.invoke('ingest:queue:continue', itemId),
    resumeReadingQueue: () => ipcRenderer.invoke('ingest:reading-queue:resume'),
    intelligence: (sessionId) => ipcRenderer.invoke('ingest:intelligence', sessionId),
    ask: (sessionId, question) => ipcRenderer.invoke('ingest:ask', sessionId, question),
    compare: (sessionId, options) => ipcRenderer.invoke('ingest:compare', sessionId, options),
    graph: (sessionId) => ipcRenderer.invoke('ingest:graph', sessionId),
    export: (sessionId, format) => ipcRenderer.invoke('ingest:export', sessionId, format),
    exportSave: (sessionId, format) => ipcRenderer.invoke('ingest:export:save', sessionId, format),
    openBook: (documentId) => ipcRenderer.invoke('ingest:open', documentId),
    reveal: (documentId) => ipcRenderer.invoke('ingest:reveal', documentId),
    onEvent: (handler) => {
      const listener = (_e, event) => handler(event);
      ipcRenderer.on('ingest:event', listener);
      return () => ipcRenderer.removeListener('ingest:event', listener);
    }
  },

  // Performance and scheduler introspection for the benchmark harness and the
  // diagnostics panel. Read-only except `scheduler.pause()` and `cancel()`.
  perf: {
    snapshot: () => ipcRenderer.invoke('perf:snapshot'),
    summary: () => ipcRenderer.invoke('perf:summary'),
    reset: () => ipcRenderer.invoke('perf:reset'),
    mark: (name) => ipcRenderer.invoke('perf:mark', String(name)),
    memory: () => ipcRenderer.invoke('perf:memory')
  },
  scheduler: {
    stats: () => ipcRenderer.invoke('scheduler:stats'),
    pause: (paused) => ipcRenderer.invoke('scheduler:pause', Boolean(paused)),
    cancel: (target) => ipcRenderer.invoke('scheduler:cancel', target || {})
  },

  // Local Deep Research bridge. One namespace, one envelope ({ ok, ...payload }),
  // the same discipline as the rest of flipbook: the renderer sends ids, queries
  // and settings — never a result to be stored, and never a key or provider.
  ldr: (() => {
    const call = (channel, payload) => ipcRenderer.invoke(channel, payload);
    const on = (channel, handler) => {
      if (typeof handler !== 'function') return () => {};
      const listener = (_event, message) => handler(message);
      ipcRenderer.on(channel, listener);
      return () => ipcRenderer.removeListener(channel, listener);
    };
    return {
      status: () => call('ldr:status'),
      health: () => call('ldr:health'),
      engines: () => call('ldr:engines'),
      search: (params) => call('ldr:engine:search', params || {}),
      strategies: () => call('ldr:strategies'),
      run: (params) => call('ldr:run', params || {}),
      cancelRun: (id) => call('ldr:run:cancel', id),
      runs: () => call('ldr:runs'),
      runGet: (id) => call('ldr:run:get', id),
      chatStart: (params) => call('ldr:chat:start', params || {}),
      chatSend: (params) => call('ldr:chat:send', params || {}),
      chatList: () => call('ldr:chat:list'),
      chatGet: (id) => call('ldr:chat:get', id),
      chatCancel: (id) => call('ldr:chat:cancel', id),
      subscriptionsCreate: (params) => call('ldr:subscriptions:create', params || {}),
      subscriptionsList: () => call('ldr:subscriptions:list'),
      subscriptionsUpdate: (id, patch) => call('ldr:subscriptions:update', { id, patch: patch || {} }),
      subscriptionsRemove: (id) => call('ldr:subscriptions:remove', id),
      subscriptionsRun: (id) => call('ldr:subscriptions:run', id),
      digests: () => call('ldr:digests'),
      analytics: () => call('ldr:analytics'),
      egressGet: () => call('ldr:egress:get'),
      egressSet: (scope) => call('ldr:egress:set', scope),
      configGet: () => call('ldr:config:get'),
      configSet: (patch) => call('ldr:config:set', patch || {}),
      providers: () => call('ldr:providers'),
      apiStart: (opts) => call('ldr:api:start', opts || {}),
      apiStop: () => call('ldr:api:stop'),
      apiStatus: () => call('ldr:api:status'),
      mcpStart: (opts) => call('ldr:mcp:start', opts || {}),
      mcpStop: () => call('ldr:mcp:stop'),
      mcpStatus: () => call('ldr:mcp:status'),
      vectorUpsert: (params) => call('ldr:vector:upsert', params || {}),
      vectorQuery: (params) => call('ldr:vector:query', params || {}),
      vectorStats: () => call('ldr:vector:stats'),
      journalScore: (params) => call('ldr:journal:score', params || {}),
      journalSources: () => call('ldr:journal:sources'),
      journalDashboard: () => call('ldr:journal:dashboard'),
      historyList: () => call('ldr:history:list'),
      historySearch: (params) => call('ldr:history:search', params || {}),
      historyStats: () => call('ldr:history:stats'),
      exportMarkdown: (params) => call('ldr:export:markdown', params || {}),
      exportPdf: (params) => call('ldr:export:pdf', params || {}),
      exportSave: (params) => call('ldr:export:save', params || {}),
      rateLimitStats: () => call('ldr:ratelimit:stats'),
      evalsRun: (params) => call('ldr:evals:run', params || {}),
      evalsList: () => call('ldr:evals:list'),
      evalsGet: (params) => call('ldr:evals:get', params || {}),
      evalsCompare: (params) => call('ldr:evals:compare', params || {}),
      onEvent: (handler) => on('ldr:event', handler),
      onChatEvent: (handler) => on('ldr:chat:event', handler),
      onDigestEvent: (handler) => on('ldr:digest', handler)
    };
  })(),

  // Research Lab (Batch 2). Literal channel names are deliberate: this
  // preload is sandboxed, and the repository's seam test resolves them by
  // static parsing. No generic invoke is exposed.
  lab: {
    status: () => ipcRenderer.invoke('lab:status'),
    start: (params) => ipcRenderer.invoke('lab:start', params || {}),
    get: (sessionId) => ipcRenderer.invoke('lab:get', sessionId),
    list: (params) => ipcRenderer.invoke('lab:list', params || {}),
    pause: (sessionId) => ipcRenderer.invoke('lab:pause', sessionId),
    resume: (sessionId) => ipcRenderer.invoke('lab:resume', sessionId),
    cancel: (sessionId) => ipcRenderer.invoke('lab:cancel', sessionId),
    retryAgent: (sessionId, agentId) => ipcRenderer.invoke('lab:retry-agent', sessionId, agentId),
    remove: (sessionId) => ipcRenderer.invoke('lab:remove', sessionId),

    reviewGenerate: (params) => ipcRenderer.invoke('lab:review:generate', params || {}),
    reviewList: (params) => ipcRenderer.invoke('lab:review:list', params || {}),
    reviewGet: (id) => ipcRenderer.invoke('lab:review:get', id),
    reviewExport: (id, format) => ipcRenderer.invoke('lab:review:export', id, format),

    gapsAnalyze: (params) => ipcRenderer.invoke('lab:gaps:analyze', params || {}),
    gapsList: (params) => ipcRenderer.invoke('lab:gaps:list', params || {}),
    gapsGet: (id) => ipcRenderer.invoke('lab:gaps:get', id),

    compare: (params) => ipcRenderer.invoke('lab:compare', params || {}),
    compareGet: (id) => ipcRenderer.invoke('lab:compare:get', id),
    compareList: (params) => ipcRenderer.invoke('lab:compare:list', params || {}),

    verify: (params) => ipcRenderer.invoke('lab:verify', params || {}),
    verifyGet: (id) => ipcRenderer.invoke('lab:verify:get', id),
    verifyList: (params) => ipcRenderer.invoke('lab:verify:list', params || {}),

    citationsBuild: (params) => ipcRenderer.invoke('lab:citations:build', params || {}),
    citationsNeighborhood: (params) => ipcRenderer.invoke('lab:citations:neighborhood', params || {}),
    citationsTimeline: (params) => ipcRenderer.invoke('lab:citations:timeline', params || {}),
    citationsGet: (id) => ipcRenderer.invoke('lab:citations:get', id),

    questionsGenerate: (params) => ipcRenderer.invoke('lab:questions:generate', params || {}),
    questionsSave: (params) => ipcRenderer.invoke('lab:questions:save', params || {}),
    questionsList: (params) => ipcRenderer.invoke('lab:questions:list', params || {}),
    questionsGet: (id) => ipcRenderer.invoke('lab:questions:get', id),

    chatNew: (params) => ipcRenderer.invoke('lab:chat:new', params || {}),
    chatAsk: (params) => ipcRenderer.invoke('lab:chat:ask', params || {}),
    chatHistory: (id) => ipcRenderer.invoke('lab:chat:history', id),
    chatCancel: (id) => ipcRenderer.invoke('lab:chat:cancel', id),
    chatList: () => ipcRenderer.invoke('lab:chat:list'),

    noteCreate: (params) => ipcRenderer.invoke('lab:note:create', params || {}),
    noteUpdate: (id, patch) => ipcRenderer.invoke('lab:note:update', id, patch || {}),
    noteList: (params) => ipcRenderer.invoke('lab:note:list', params || {}),
    projectCreate: (params) => ipcRenderer.invoke('lab:project:create', params || {}),
    projectList: () => ipcRenderer.invoke('lab:project:list'),
    reportCreate: (params) => ipcRenderer.invoke('lab:report:create', params || {}),
    reportUpdate: (id, patch) => ipcRenderer.invoke('lab:report:update', id, patch || {}),
    reportList: (params) => ipcRenderer.invoke('lab:report:list', params || {}),
    reportExport: (id, format) => ipcRenderer.invoke('lab:report:export', id, format),

    openDocument: (documentId, location) => ipcRenderer.invoke('lab:openDocument', documentId, location || {}),

    onEvent: (handler) => {
      if (typeof handler !== 'function') return () => {};
      const listener = (_event, payload) => handler(payload);
      ipcRenderer.on('lab:event', listener);
      return () => ipcRenderer.removeListener('lab:event', listener);
    },
    onOpenDocument: (handler) => {
      if (typeof handler !== 'function') return () => {};
      const listener = (_event, payload) => handler(payload);
      ipcRenderer.on('lab:open-document', listener);
      return () => ipcRenderer.removeListener('lab:open-document', listener);
    }
  }
});

// ============================================================================
// Cloud Explorer bridge (Feature 03).
//
// Inline, not required: Electron sandboxes preload scripts, and a sandboxed
// preload can only require a small polyfilled set of modules. The canonical
// factory lives in main/cloud/bridge.js and is unit-tested there; this block is
// checked against that module's channel map by test/cloud-contracts.test.js.
//
// It exposes operations only. There is no generic invoke, and no method returns
// a token: credentials stay in the main process and in the OS credential store.
// ============================================================================
contextBridge.exposeInMainWorld('flipbookCloud', (() => {
  const METHODS = {
  "status": "status",
  "providers": "providers",
  "configuration": "configuration",
  "configure": "configure",
  "connect": "connect",
  "disconnect": "disconnect",
  "reauthorize": "reauthorize",
  "setWrite": "setWrite",
  "sync": "sync",
  "syncAll": "syncAll",
  "cancelSync": "cancelSync",
  "syncStatus": "syncStatus",
  "listCloud": "listCloud",
  "listAll": "listAll",
  "tree": "tree",
  "facets": "facets",
  "duplicates": "duplicates",
  "duplicateMap": "duplicateMap",
  "scanDuplicates": "scanDuplicates",
  "dismissDuplicate": "dismissDuplicate",
  "open": "open",
  "prepareOpen": "prepareOpen",
  "ensureLocal": "ensureLocal",
  "pin": "pin",
  "unpin": "unpin",
  "cancelDownload": "cancelDownload",
  "upload": "upload",
  "conflicts": "conflicts",
  "resolveConflict": "resolveConflict",
  "graph": "graph",
  "graphExtraEdges": "graphExtraEdges",
  "graphLegend": "graphLegend"
};
  const call = (channel, payload) => ipcRenderer.invoke('cloud:' + channel, payload && typeof payload === 'object' ? payload : {}).then((envelope) => {
    if (envelope && envelope.ok === true) return envelope.data;
    const error = new Error((envelope && envelope.error && envelope.error.message) || 'Cloud operation failed');
    error.name = 'CloudError';
    error.code = envelope && envelope.error && envelope.error.code;
    error.status = envelope && envelope.error && envelope.error.status;
    error.provider = envelope && envelope.error && envelope.error.provider;
    error.retryable = Boolean(envelope && envelope.error && envelope.error.retryable);
    error.details = envelope && envelope.error && envelope.error.details;
    throw error;
  });
  const api = {};
  for (const [channel, method] of Object.entries(METHODS)) {
    api[method] = (payload) => call(channel, payload);
  }
  api.onEvent = (handler) => {
    if (typeof handler !== 'function') return () => {};
    const listener = (_event, message) => handler(message);
    ipcRenderer.on('cloud:event', listener);
    return () => ipcRenderer.removeListener('cloud:event', listener);
  };
  return api;
})());

// ============================================================================
// Batch 5 bridge (Features 41-50).
//
// ONE narrow channel, `batch5:call`, dispatches to an op whitelist owned by
// main/batch5/index.js. The renderer cannot invoke arbitrary main-process
// handlers through this bridge, and no file system or process API crosses it.
// Payloads are cloned by structured clone in Electron; keep them small.
// ============================================================================
contextBridge.exposeInMainWorld('batch5', {
  call: (op, payload) => ipcRenderer.invoke('batch5:call', String(op || ''), payload && typeof payload === 'object' ? payload : {}),
  ready: () => ipcRenderer.invoke('batch5:ready'),
  onEvent: (handler) => {
    if (typeof handler !== 'function') return () => {};
    const listener = (_event, message) => handler(message);
    ipcRenderer.on('batch5:event', listener);
    return () => ipcRenderer.removeListener('batch5:event', listener);
  }
});
