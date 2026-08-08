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
  saveProgress: (id, page) => ipcRenderer.invoke('books:saveProgress', id, page),
  readFile: (idOrPath) => ipcRenderer.invoke('books:readFile', idOrPath),
  addBookmark: (bookId, page, label) => ipcRenderer.invoke('bookmarks:add', bookId, page, label),
  listBookmarks: (bookId) => ipcRenderer.invoke('bookmarks:list', bookId),
  removeBookmark: (id) => ipcRenderer.invoke('bookmarks:remove', id),
  listNotes: (bookId) => ipcRenderer.invoke('notes:list', bookId),
  addNote: (bookId, page, content) => ipcRenderer.invoke('notes:add', bookId, page, content)
});
