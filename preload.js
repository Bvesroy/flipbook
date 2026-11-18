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
  removeOffline: (id) => ipcRenderer.invoke('library:removeOffline', id),
  onLibraryChanged: (handler) => {
    ipcRenderer.on('library:changed', () => handler());
  },
  recentBooks: () => ipcRenderer.invoke('books:recent'),
  listFolders: () => ipcRenderer.invoke('folders:list'),
  updateBook: (id, patch) => ipcRenderer.invoke('books:update', id, patch),
  toggleFavorite: (id) => ipcRenderer.invoke('books:toggleFavorite', id),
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

    // The reader panel: returns a cached payload immediately, refreshes behind.
    onDocumentOpen: (params) => ipcRenderer.invoke('discovery:on-open', params || {}),
    related: (params) => ipcRenderer.invoke('discovery:related', params || {}),
    run: (params) => ipcRenderer.invoke('discovery:discover', params || {}),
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
      compare: (params) => ipcRenderer.invoke('discovery:analyst:compare', params || {})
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
  addNote: (bookId, page, content) => ipcRenderer.invoke('notes:add', bookId, page, content),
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
    save: (bookId, list) => ipcRenderer.invoke('annotations:save', bookId, list)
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
    forBook: (bookId) => ipcRenderer.invoke('collections:forBook', bookId)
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
  // main -> renderer notification that the window entered/left full screen
  onFullScreen: (handler) => {
    ipcRenderer.on('window:fullscreen', (_e, isFull) => handler(!!isFull));
  },
  windowControl: (action) => ipcRenderer.invoke('window:control', action),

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
