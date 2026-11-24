const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Menu commands the main process can push into the renderer.
const MENU_CHANNELS = ['menu:settings', 'menu:import', 'menu:importFolder', 'menu:addFolder', 'menu:newCollection', 'menu:view', 'menu:layout',
  'menu:toggleSidebar', 'menu:toggleInspector', 'menu:search', 'menu:openSelected', 'menu:toggleFavorite',
  'menu:nextPage', 'menu:prevPage', 'menu:addBookmark', 'menu:editPages', 'menu:downloadOffline',
  'menu:removeOffline', 'menu:removeSelected', 'menu:deleteSelected', 'menu:exportBackup', 'menu:importRestore',
  // tab system
  'menu:newTab', 'menu:closeTab', 'menu:closeAllTabs', 'menu:reopenTab', 'menu:selectTab', 'menu:nextTab',
  'menu:prevTab', 'menu:saveWorkspace', 'menu:snapshotWorkspace', 'menu:restoreSession', 'menu:splitView',
  'menu:toggleTabBar'];

contextBridge.exposeInMainWorld('flipbook', {
  platform: process.platform,
  ping: () => ipcRenderer.invoke('ping'),
  getAppPath: () => ipcRenderer.invoke('getAppPath'),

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
    path: (id) => ipcRenderer.invoke('categories:path', id)
  },

  // tags
  tags: {
    list: () => ipcRenderer.invoke('tags:list'),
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
  libraryFavorites: () => ipcRenderer.invoke('library:favorites'),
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
    stats: () => ipcRenderer.invoke('journal:stats'),
    get: (id) => ipcRenderer.invoke('journal:get', id),
    open: (id) => ipcRenderer.invoke('journal:open', id),
    create: (patch) => ipcRenderer.invoke('journal:create', patch || {}),
    welcome: () => ipcRenderer.invoke('journal:welcome'),
    update: (id, patch) => ipcRenderer.invoke('journal:update', id, patch || {}),
    updatePage: (id, page, patch) => ipcRenderer.invoke('journal:updatePage', id, page, patch || {}),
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
    search: (id, query, options) => ipcRenderer.invoke('journal:search', id, query, options || {}),
    toc: (id) => ipcRenderer.invoke('journal:toc', id),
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
    addItem: (id, item) => ipcRenderer.invoke('collections:addItem', id, item),
    removeItem: (itemId) => ipcRenderer.invoke('collections:removeItem', itemId),
    forBook: (bookId) => ipcRenderer.invoke('collections:forBook', bookId),
    moveItem: (itemId, targetCollectionId) => ipcRenderer.invoke('collections:moveItem', itemId, targetCollectionId),
    search: (id, query) => ipcRenderer.invoke('collections:search', id, query),
    exportMetadata: (id, format) => ipcRenderer.invoke('collections:export', id, format),
    folders: () => ipcRenderer.invoke('collections:folders'),
    createFolder: (name) => ipcRenderer.invoke('collections:createFolder', name),
    setFolder: (collectionId, folderId) => ipcRenderer.invoke('collections:setFolder', collectionId, folderId)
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
  search: {
    crossDocument: (query, opts) => ipcRenderer.invoke('search:crossDocument', query, opts || {}),
    indexStatus: (bookIds) => ipcRenderer.invoke('search:indexStatus', bookIds)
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

  // main -> renderer notification that the window entered/left full screen
  onFullScreen: (handler) => {
    ipcRenderer.on('window:fullscreen', (_e, isFull) => handler(!!isFull));
  },
  windowControl: (action) => ipcRenderer.invoke('window:control', action),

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
