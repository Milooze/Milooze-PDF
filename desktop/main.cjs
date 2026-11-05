/*
 * Milooze PDF — application de bureau (Electron).
 *
 * L'application web est servie par un protocole privilégié `app://` (contexte
 * sécurisé : workers, WebAssembly et polices fonctionnent comme sur le web),
 * sans serveur local ni accès réseau autre que l'API Anthropic, utilisée
 * seulement si l'utilisateur configure sa clé.
 */
const { app, BrowserWindow, ipcMain, protocol, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const APP_DIR = path.join(__dirname, 'app');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.pfb': 'application/octet-stream',
  '.bcmap': 'application/octet-stream',
  '.icc': 'application/vnd.iccprofile',
  '.gz': 'application/gzip',
};

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

/** Fichiers PDF / projets passés en argument (ouverture depuis l'explorateur). */
function filesFromArgs(argv) {
  return argv.slice(1).filter((a) => /\.(pdf|json)$/i.test(a) && fs.existsSync(a));
}

let mainWindow = null;
let rendererReady = false;
const pending = [];

function sendFile(file) {
  if (!mainWindow || !rendererReady) {
    pending.push(file);
    return;
  }
  try {
    const bytes = fs.readFileSync(file);
    mainWindow.webContents.send('open-file', { name: path.basename(file), bytes });
  } catch (err) {
    console.error('Lecture impossible :', file, err);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: '#0B0F17',
    title: 'Milooze PDF',
    icon: path.join(__dirname, 'app', 'icons', 'icon-512.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  // Liens externes : navigateur du système.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('app://')) {
      event.preventDefault();
      if (/^https?:/i.test(url)) void shell.openExternal(url);
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    rendererReady = false;
  });
  void mainWindow.loadURL('app://milooze/index.html');
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    for (const f of filesFromArgs(argv)) sendFile(f);
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  // macOS : fichier déposé sur l'icône ou « Ouvrir avec ».
  app.on('open-file', (event, file) => {
    event.preventDefault();
    sendFile(file);
  });

  app.whenReady().then(() => {
    protocol.handle('app', async (request) => {
      const url = new URL(request.url);
      let rel = decodeURIComponent(url.pathname);
      if (rel === '/' || rel === '') rel = '/index.html';
      const file = path.normalize(path.join(APP_DIR, rel));
      if (!file.startsWith(APP_DIR)) return new Response('Interdit', { status: 403 });
      try {
        const data = await fs.promises.readFile(file);
        return new Response(data, { headers: { 'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream' } });
      } catch {
        return new Response('Introuvable', { status: 404 });
      }
    });
    // Permissions : aucune (ni caméra, ni micro, ni géolocalisation…).
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    ipcMain.on('renderer-ready', () => {
      rendererReady = true;
      for (const f of pending.splice(0)) sendFile(f);
    });
    for (const f of filesFromArgs(process.argv)) pending.push(f);
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
