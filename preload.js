const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Menu commands the main process can push into the renderer.
const MENU_CHANNELS = ['menu:settings', 'menu:import', 'menu:importFolder', 'menu:addFolder', 'menu:newCollection', 'menu:view',
  'menu:toggleSidebar', 'menu:toggleInspector', 'menu:search', 'menu:openSelected', 'menu:toggleFavorite',
  'menu:nextPage', 'menu:prevPage', 'menu:addBookmark', 'menu:editPages', 'menu:downloadOffline',
  'menu:removeOffline', 'menu:removeSelected', 'menu:deleteSelected'];

contextBridge.exposeInMainWorld('flipbook', {
  platform: process.platform,
  ping: () => ipcRenderer.invoke('ping'),
  getAppPath: () => ipcRenderer.invoke('getAppPath'),

  // library
  listBooks: (opts) => ipcRenderer.invoke('books:list', opts || {}),
  importBooks: () => ipcRenderer.invoke('books:import'),
  importFolder: () => ipcRenderer.invoke('books:importFolder'),
  importPaths: (file) => {
    const p = webUtils.getPathForFile(file);
    return p ? ipcRenderer.invoke('books:importPaths', [p]) : Promise.resolve({ imported: [], failed: 0 });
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
    openFile: (folderId, name) => ipcRenderer.invoke('folders:openFile', folderId, name)
  },

  // home / browsing / search
  libraryHome: () => ipcRenderer.invoke('library:home'),
  libraryAll: (opts) => ipcRenderer.invoke('library:all', opts || {}),
  librarySearch: (query, opts) => ipcRenderer.invoke('library:search', query, opts || {}),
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
  closeStream: (id) => ipcRenderer.invoke('stream:close', id),
  isRemote: (id) => ipcRenderer.invoke('stream:isRemote', id),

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
  listNotes: (bookId) => ipcRenderer.invoke('notes:list', bookId),
  addNote: (bookId, page, content) => ipcRenderer.invoke('notes:add', bookId, page, content),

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

  // menu bridge
  onMenu: (handler) => {
    for (const ch of MENU_CHANNELS) {
      ipcRenderer.on(ch, (_e, payload) => handler(ch.replace('menu:', ''), payload));
    }
  },
  // main -> renderer notification that the window entered/left full screen
  onFullScreen: (handler) => {
    ipcRenderer.on('window:fullscreen', (_e, isFull) => handler(!!isFull));
  },
  windowControl: (action) => ipcRenderer.invoke('window:control', action)
});
