const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('flipbook', {
  ping: () => ipcRenderer.invoke('ping'),
  getAppPath: () => ipcRenderer.invoke('getAppPath')
});
