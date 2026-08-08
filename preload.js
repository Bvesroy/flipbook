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
  listFolders: () => ipcRenderer.invoke('folders:list')
});
