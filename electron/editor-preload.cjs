'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('hangarEditor', {
  getInit: () => ipcRenderer.invoke('asset-editor:get-init'),
  save: (payload) => ipcRenderer.invoke('asset-editor:save', payload),
  cancel: () => ipcRenderer.invoke('asset-editor:cancel'),
});
