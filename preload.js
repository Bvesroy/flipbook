const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('flipbook', {
  ping: () => ipcRenderer.invoke('ping'),
  getAppPath: () => ipcRenderer.invoke('getAppPath'),
  listBooks: (opts) => ipcRenderer.invoke('books:list', opts || {}),
  importBooks: () => ipcRenderer.invoke('books:import'),
  importFolder: () => ipcRenderer.invoke('books:importFolder'),
  importPaths: (file) => {
    const p = webUtils.getPathForFile(file);
    return p ? ipcRenderer.invoke('books:importPaths', [p]) : Promise.resolve({ imported: [], failed: 0 });
  },
  removeBook: (id) => ipcRenderer.invoke('books:remove', id),
  recentBooks: () => ipcRenderer.invoke('books:recent'),
  listFolders: () => ipcRenderer.invoke('folders:list'),
  openBook: (id) => ipcRenderer.invoke('books:open', id),
  saveProgress: (id, page, sessionStartedAt) => ipcRenderer.invoke('books:saveProgress', id, page, sessionStartedAt),
  readingHistory: (id, limit) => ipcRenderer.invoke('books:readingHistory', id, limit),
  resumePoint: (id) => ipcRenderer.invoke('books:resumePoint', id),
  readFile: (id) => ipcRenderer.invoke('books:readFile', id),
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
  }
});
