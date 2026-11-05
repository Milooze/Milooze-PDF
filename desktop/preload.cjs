// Pont minimal et sûr (isolation de contexte) entre l'application et Electron.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('miloozeDesktop', {
  platform: process.platform,
  /** Fichiers ouverts avec l'application (double-clic, « Ouvrir avec », glisser sur l'icône). */
  onOpenFile(callback) {
    const listener = (_event, file) => callback(file);
    ipcRenderer.on('open-file', listener);
    ipcRenderer.send('renderer-ready');
    return () => ipcRenderer.removeListener('open-file', listener);
  },
});
