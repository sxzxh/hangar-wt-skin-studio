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
  blender: {
    open: () => ipcRenderer.invoke('hangar:open-blender'),
  },
  appInfo: () => ipcRenderer.invoke('hangar:app-info'),
  quitApp: () => ipcRenderer.invoke('hangar:quit-app'),
  assets: {
    load: () => ipcRenderer.invoke('hangar:assets-load'),
    save: (asset) => ipcRenderer.invoke('hangar:assets-save', asset),
    remove: (id) => ipcRenderer.invoke('hangar:assets-delete', id),
  },
  cdk: {
    getSettings: () => ipcRenderer.invoke('hangar:cdk-settings-get'),
    chooseExecutable: () => ipcRenderer.invoke('hangar:cdk-choose-exe'),
    chooseOutput: () => ipcRenderer.invoke('hangar:cdk-choose-output'),
    chooseGame: () => ipcRenderer.invoke('hangar:extractor-choose-game'),
    saveSettings: (settings) =>
      ipcRenderer.invoke('hangar:extractor-save-settings', settings),
    run: (vehicle) => ipcRenderer.invoke('hangar:extractor-run', vehicle),
    launch: (executable) => ipcRenderer.invoke('hangar:cdk-launch', executable),
    startWatch: (outputDir) => ipcRenderer.invoke('hangar:cdk-watch-start', outputDir),
    stopWatch: () => ipcRenderer.invoke('hangar:cdk-watch-stop'),
    readBundle: (objPath) => ipcRenderer.invoke('hangar:cdk-read-bundle', objPath),
    onObjDetected: (callback) => {
      const listener = (_event, objPath) => callback(objPath);
      ipcRenderer.on('hangar:cdk-obj', listener);
      return () => ipcRenderer.removeListener('hangar:cdk-obj', listener);
    },
  },
  extractor: {
    status: () => ipcRenderer.invoke('hangar:extractor-status'),
    ensure: () => ipcRenderer.invoke('hangar:extractor-ensure'),
    install: () => ipcRenderer.invoke('hangar:extractor-download'),
    runHeadless: (payload) =>
      ipcRenderer.invoke('hangar:extractor-run-headless', payload),
    launch: () => ipcRenderer.invoke('hangar:extractor-launch'),
    onProgress: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('hangar:extractor-progress', listener);
      return () => ipcRenderer.removeListener('hangar:extractor-progress', listener);
    },
  },
});
