const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dreikantercut', {
  version: '1.0.0',
  platform: process.platform,
  exportMp4: (payload) => ipcRenderer.invoke('export:mp4', payload),
  transcodeMp4: (payload) => ipcRenderer.invoke('transcode:mp4', payload),
  appInfo: () => ipcRenderer.invoke('app:info'),
  onMenuAction: (callback) => {
    const handler = (_event, action) => callback(action);
    ipcRenderer.on('menu:action', handler);
    return () => ipcRenderer.removeListener('menu:action', handler);
  }
});
