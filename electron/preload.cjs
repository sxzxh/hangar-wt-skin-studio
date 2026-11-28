'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  isDesktop: true,
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
  saveFile: (payload) => ipcRenderer.invoke('hangar:save-file', payload),
  appInfo: () => ipcRenderer.invoke('hangar:app-info'),
  quitApp: () => ipcRenderer.invoke('hangar:quit-app'),
  assets: {
    load: () => ipcRenderer.invoke('hangar:assets-load'),
    save: (asset) => ipcRenderer.invoke('hangar:assets-save', asset),
    remove: (id) => ipcRenderer.invoke('hangar:assets-delete', id),
  },
});
