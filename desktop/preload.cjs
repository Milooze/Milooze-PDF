// Pont minimal et sûr (isolation de contexte) entre l'application et Electron.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('miloozeDesktop', {
  platform: process.platform,
  /** Dernière version publiée : { ok, current, latest, newer, page, download } ou { ok: false, reason }. */
  checkForUpdate() {
    return ipcRenderer.invoke('check-update');
  },
  /** Version de l'application installée. */
  getVersion() {
    return ipcRenderer.invoke('app-version');
  },
  /** Ouvre une adresse https dans le navigateur du système. */
  openExternal(url) {
    return ipcRenderer.invoke('open-external', url);
  },
  /** Fichiers ouverts avec l'application (double-clic, « Ouvrir avec », glisser sur l'icône). */
  onOpenFile(callback) {
    const listener = (_event, file) => callback(file);
    ipcRenderer.on('open-file', listener);
    ipcRenderer.send('renderer-ready');
    return () => ipcRenderer.removeListener('open-file', listener);
  },
});
