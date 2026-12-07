// Copie la build web (../dist) dans app/ pour l'empaquetage Electron.
const fs = require('node:fs');
const path = require('node:path');
const src = path.join(__dirname, '..', 'dist');
const dst = path.join(__dirname, 'app');
if (!fs.existsSync(path.join(src, 'index.html'))) {
  console.error('Build web absente : lancez « npm run build » à la racine de milooze-pdf.');
  process.exit(1);
}
fs.rmSync(dst, { recursive: true, force: true });
fs.cpSync(src, dst, { recursive: true });
// Le service worker ne sert qu'à la version web (hors ligne) : inutile ici.
fs.rmSync(path.join(dst, 'sw.js'), { force: true });
console.log('Application web copiée dans', dst);
