/*
 * Milooze PDF — application de bureau (Electron).
 *
 * L'application web est servie par un protocole privilégié `app://` (contexte
 * sécurisé : workers, WebAssembly et polices fonctionnent comme sur le web),
 * sans serveur local ni accès réseau autre que l'API Anthropic (seulement si
 * l'utilisateur configure sa clé) et la vérification des nouvelles versions
 * (page Releases, désactivable dans les Paramètres).
 */
const { app, BrowserWindow, ipcMain, protocol, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const APP_DIR = path.join(__dirname, 'app');
const PKG = require('./package.json');

/* ------------------------------------------------------------------ */
/* Mises à jour : dernière version publiée sur la page Releases        */
/* ------------------------------------------------------------------ */

/** « 1.0.12 » > « 1.0.9 » (numéros comparés un à un). */
function compareVersions(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** Fichier de la release adapté à ce système (sinon la page de la release). */
function assetFor(assets) {
  const names = { win32: /Windows-installateur\.exe$|Windows-portable\.exe$/, darwin: /macOS\.dmg$/, linux: /Linux\.AppImage$/ };
  const re = names[process.platform];
  const found = re ? assets.filter((a) => re.test(a.name)) : [];
  // Windows : la version portable si l'application tourne en portable.
  const portable = !!process.env.PORTABLE_EXECUTABLE_FILE;
  return (found.find((a) => (portable ? /portable/ : /installateur/).test(a.name)) ?? found[0])?.browser_download_url ?? null;
}

/**
 * Interroge l'API publique des releases (aucune donnée personnelle envoyée).
 * Un dépôt privé répond 404 : la vérification est alors impossible.
 */
async function checkForUpdate() {
  const { repo, tagPrefix = '' } = PKG.miloozeUpdate ?? {};
  const current = app.getVersion();
  if (!repo) return { ok: false, reason: 'unconfigured', current };
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Milooze-PDF-Desktop' },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return { ok: false, reason: res.status === 404 ? 'private' : 'http', status: res.status, current };
    const json = await res.json();
    const latest = String(json.tag_name ?? '').replace(tagPrefix, '').replace(/^v/, '');
    return {
      ok: true,
      current,
      latest,
      newer: compareVersions(latest, current) > 0,
      page: json.html_url,
      download: assetFor(json.assets ?? []),
      publishedAt: json.published_at ?? null,
    };
  } catch {
    return { ok: false, reason: 'offline', current };
  }
}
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
    ipcMain.handle('check-update', () => checkForUpdate());
    ipcMain.handle('app-version', () => app.getVersion());
    ipcMain.handle('open-external', (_event, url) => {
      // Seulement des adresses web sûres (page ou fichier de la release).
      if (typeof url === 'string' && /^https:\/\//i.test(url)) void shell.openExternal(url);
    });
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
