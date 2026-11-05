/*
 * Service worker de Milooze PDF : fonctionnement hors ligne (coquille de
 * l'application et ressources mises en cache à l'usage) et réception des
 * fichiers partagés depuis les autres applications (Web Share Target).
 *
 * Les documents ne quittent jamais l'appareil : seuls les fichiers de
 * l'application sont mis en cache ; un fichier partagé est déposé dans un
 * cache local puis lu et effacé par l'application au démarrage.
 */
const VERSION = 'milooze-v1';
const SHELL = `${VERSION}-shell`;
const RUNTIME = `${VERSION}-runtime`;
const SHARE = 'milooze-share';
const SHELL_FILES = ['./', './index.html', './manifest.webmanifest', './favicon.svg', './icons/icon-192.png', './icons/icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((cache) => cache.addAll(SHELL_FILES))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== RUNTIME && k !== SHARE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function receiveShare(request) {
  const form = await request.formData();
  const cache = await caches.open(SHARE);
  const files = form.getAll('file').filter((f) => f && typeof f === 'object' && 'arrayBuffer' in f);
  let i = 0;
  for (const file of files) {
    await cache.put(
      new Request(`./shared/${Date.now()}-${i++}`),
      new Response(file, { headers: { 'content-type': file.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name || 'document.pdf') } }),
    );
  }
  return Response.redirect(new URL(`./?share-target=${files.length}`, self.registration.scope).href, 303);
}

/** Ressources nommées par empreinte (immuables) : cache d'abord. */
function isImmutable(url) {
  return /\/assets\/|\/pdfjs\/|\/tesseract\//.test(url.pathname);
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) (await caches.open(RUNTIME)).put(request, response.clone());
  return response;
}

async function networkFirst(request) {
  try {
    const response = await fetch(request);
    if (response.ok) (await caches.open(SHELL)).put('./index.html', response.clone());
    return response;
  } catch {
    return (await caches.match('./index.html')) || (await caches.match('./')) || Response.error();
  }
}

async function staleWhileRevalidate(request) {
  const cached = await caches.match(request);
  const network = fetch(request)
    .then(async (response) => {
      if (response.ok) (await caches.open(RUNTIME)).put(request, response.clone());
      return response;
    })
    .catch(() => cached || Response.error());
  return cached || network;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // API Anthropic, etc. : jamais interceptées.
  if (request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    event.respondWith(receiveShare(request));
    return;
  }
  if (request.method !== 'GET') return;
  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request));
    return;
  }
  event.respondWith(isImmutable(url) ? cacheFirst(request) : staleWhileRevalidate(request));
});
