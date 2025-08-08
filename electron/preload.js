const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('electron', {
  openUrl: (url) => ipcRenderer.invoke('open-url', url),
  notify: (title, body) => ipcRenderer.invoke('notify', title, body)
});
