const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('antenn', {
  loadCatalog: (force) => ipcRenderer.invoke('catalog:load', { force }),
  setStreamRule: (rule) => ipcRenderer.invoke('stream:rule', rule),
  fetchText: (url) => ipcRenderer.invoke('net:text', url),
  openExternal: (url) => ipcRenderer.invoke('shell:open', url),
  info: () => ipcRenderer.invoke('app:info')
});
