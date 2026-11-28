const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dreikantercut', {
  platform: process.platform,
  transcodeMp4: (payload) => ipcRenderer.invoke('transcode:mp4', payload),
  appInfo: () => ipcRenderer.invoke('app:info'),
  onMenuAction: (callback) => {
    const handler = (_event, action) => callback(action);
    ipcRenderer.on('menu:action', handler);
    return () => ipcRenderer.removeListener('menu:action', handler);
  }
});
