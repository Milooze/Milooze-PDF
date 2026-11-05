/**
 * Ordonnanceur de rendu pdf.js et caches d'images.
 *
 * Pensé pour les gros documents vectoriels (plans CAO : plus d'un million
 * d'opérations par page, plusieurs secondes de rendu) et pour les téléphones :
 * - file à priorités : les pages visibles passent toujours avant les
 *   vignettes, qui ne se rendent qu'une à la fois et seulement quand aucune
 *   page visible n'attend ;
 * - cache des rendus de page sous budget mémoire (réaffichage instantané au
 *   retour sur une page, aperçu flou immédiat pendant un zoom) ;
 * - vignettes dérivées des rendus de page (aucun rendu pdf.js en plus), à
 *   une taille unique réutilisée par le navigateur de pages et la grille ;
 * - libération des listes d'opérations pdf.js des pages qui ne sont plus
 *   affichées (sinon des centaines de Mo restent en mémoire).
 */
import { getPage, hasPdf, onRegistryChange, pdfjs, type PDFPageProxy } from './pdfjs';

/** Téléphone / tablette, ou appareil peu doté en mémoire : budgets resserrés. */
export const CONSTRAINED =
  typeof window !== 'undefined' &&
  ((window.matchMedia?.('(pointer: coarse)').matches ?? false) || ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) <= 4);

/** Plafond de pixels par canvas (au-delà, la netteté est plafonnée). */
export const MAX_CANVAS_PIXELS = CONSTRAINED ? 12_000_000 : 20_000_000;
const PAGE_CACHE_BUDGET = (CONSTRAINED ? 160 : 420) * 1024 * 1024;
const THUMB_BUDGET_BYTES = (CONSTRAINED ? 64 : 160) * 1024 * 1024;
/** Pages pdf.js dont la liste d'opérations reste en mémoire. */
const LIVE_PDF_PAGES = CONSTRAINED ? 3 : 6;
const MAX_VISIBLE_CONCURRENCY = 2;

export const PRIORITY = { visible: 0, thumbnail: 1, prefetch: 2, background: 3 } as const;

/** Densité de pixels utilisée pour l'affichage (écrans QHD+ compris). */
export function displayDpr(): number {
  return Math.min(typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1, 4);
}

/* ------------------------------------------------------------------ */
/* File                                                                */
/* ------------------------------------------------------------------ */

interface Job {
  priority: number;
  seq: number;
  start: () => Promise<void>;
  started: boolean;
}

let seq = 0;
let runningVisible = 0;
let runningBackground = 0;
const queue: Job[] = [];

function pump() {
  queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
  for (let i = 0; i < queue.length; ) {
    const job = queue[i];
    const visible = job.priority === PRIORITY.visible;
    const visibleWaiting = queue.some((j) => j.priority === PRIORITY.visible);
    const can = visible ? runningVisible < MAX_VISIBLE_CONCURRENCY : runningBackground < 1 && runningVisible === 0 && !visibleWaiting;
    if (!can) {
      i++;
      continue;
    }
    queue.splice(i, 1);
    job.started = true;
    if (visible) runningVisible++;
    else runningBackground++;
    job.start().finally(() => {
      if (visible) runningVisible--;
      else runningBackground--;
      pump();
    });
  }
}

export interface RenderHandle {
  promise: Promise<HTMLCanvasElement | null>;
  cancel(): void;
}

export interface RenderOptions {
  priority?: number;
  /** Rotation totale à appliquer ; par défaut celle du PDF (/Rotate). */
  rotation?: number;
}

/** Échelle effective bornée pour respecter MAX_CANVAS_PIXELS. */
export function clampScale(widthPt: number, heightPt: number, scale: number): number {
  const pixels = widthPt * heightPt * scale * scale;
  if (pixels <= MAX_CANVAS_PIXELS) return scale;
  return Math.sqrt(MAX_CANVAS_PIXELS / (widthPt * heightPt));
}

/* ------------------------------------------------------------------ */
/* Pages pdf.js vivantes                                               */
/* ------------------------------------------------------------------ */

const livePages: { key: string; page: PDFPageProxy }[] = [];

/** Garde la liste d'opérations des dernières pages rendues, libère les autres. */
function touchPdfPage(key: string, page: PDFPageProxy): void {
  const i = livePages.findIndex((p) => p.key === key);
  if (i >= 0) livePages.splice(i, 1);
  livePages.push({ key, page });
  let attempts = livePages.length;
  while (livePages.length > LIVE_PDF_PAGES && attempts-- > 0) {
    const old = livePages.shift()!;
    let freed = false;
    try {
      // Refusé (false) si un rendu de cette page est en cours.
      freed = old.page.cleanup();
    } catch {
      freed = true; // document fermé
    }
    if (!freed) livePages.push(old);
  }
}

/** Options d'un rendu de région (tuile de détail). */
export interface RegionOptions extends RenderOptions {
  /** Région en pixels du rendu complet à l'échelle `scale` : x, y, largeur, hauteur. */
  region: { x: number; y: number; w: number; h: number };
}

/**
 * Rend une page dans un canvas hors écran. `scale` = pixels du canvas par point.
 * Avec `region`, seule cette portion du rendu à l'échelle `scale` est produite
 * (tuile de détail des forts zooms, sans plafond de pixels de la page entière).
 * La promesse résout `null` si le rendu est annulé.
 */
export function renderPage(sourceId: string, index: number, scale: number, opts: RenderOptions | RegionOptions = {}): RenderHandle {
  let cancelled = false;
  let task: ReturnType<PDFPageProxy['render']> | null = null;
  let resolveOut!: (c: HTMLCanvasElement | null) => void;
  let rejectOut!: (e: unknown) => void;
  const promise = new Promise<HTMLCanvasElement | null>((res, rej) => {
    resolveOut = res;
    rejectOut = rej;
  });
  const region = 'region' in opts ? opts.region : null;
  const job: Job = {
    priority: opts.priority ?? PRIORITY.visible,
    seq: seq++,
    started: false,
    start: async () => {
      if (cancelled) return resolveOut(null);
      let page: PDFPageProxy | null = null;
      try {
        page = await getPage(sourceId, index);
        if (cancelled) return resolveOut(null);
        const base = page.getViewport({ scale: 1, rotation: opts.rotation ?? page.rotate });
        const effective = region ? scale : clampScale(base.width, base.height, scale);
        const viewport = page.getViewport({ scale: effective, rotation: opts.rotation ?? page.rotate });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.floor(region ? region.w : viewport.width));
        canvas.height = Math.max(1, Math.floor(region ? region.h : viewport.height));
        task = page.render({
          canvas,
          viewport,
          background: '#ffffff',
          annotationMode: pdfjs.AnnotationMode.ENABLE,
          ...(region ? { transform: [1, 0, 0, 1, -region.x, -region.y] } : {}),
        });
        await task.promise;
        resolveOut(cancelled ? null : canvas);
      } catch (err) {
        const name = (err as { name?: string })?.name;
        if (cancelled || name === 'RenderingCancelledException') resolveOut(null);
        else rejectOut(err);
      } finally {
        if (page) touchPdfPage(`${sourceId}:${index}`, page);
      }
    },
  };
  queue.push(job);
  pump();
  return {
    promise,
    cancel() {
      if (cancelled) return;
      cancelled = true;
      if (!job.started) {
        const i = queue.indexOf(job);
        if (i >= 0) queue.splice(i, 1);
        resolveOut(null);
      } else {
        task?.cancel();
      }
    },
  };
}

/* ------------------------------------------------------------------ */
/* Cache des rendus de page                                            */
/* ------------------------------------------------------------------ */

interface PageEntry {
  canvas: HTMLCanvasElement;
  /** Pixels par point du rendu. */
  scale: number;
  bytes: number;
  lastUsed: number;
  /** Affichages en cours (jamais libéré tant que > 0). */
  leases: number;
  /** Remplacé par un rendu plus récent : libéré au dernier relâchement. */
  stale: boolean;
}

export interface PageLease {
  canvas: HTMLCanvasElement;
  scale: number;
  release(): void;
}

const pageCache = new Map<string, PageEntry>();
let pageBytes = 0;

function freeCanvas(c: HTMLCanvasElement): void {
  c.width = 0;
  c.height = 0;
}

function lease(entry: PageEntry): PageLease {
  entry.leases++;
  entry.lastUsed = performance.now();
  let done = false;
  return {
    canvas: entry.canvas,
    scale: entry.scale,
    release() {
      if (done) return;
      done = true;
      entry.leases--;
      entry.lastUsed = performance.now();
      if (entry.stale && entry.leases === 0) {
        pageBytes -= entry.bytes;
        freeCanvas(entry.canvas);
      }
      evictPages();
      notifyMemory();
    },
  };
}

function evictPages(): void {
  if (pageBytes <= PAGE_CACHE_BUDGET) return;
  const candidates = [...pageCache.entries()].filter(([, e]) => e.leases === 0).sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  for (const [key, e] of candidates) {
    if (pageBytes <= PAGE_CACHE_BUDGET * 0.85) break;
    pageCache.delete(key);
    pageBytes -= e.bytes;
    freeCanvas(e.canvas);
  }
}

/** Dernier rendu en cache d'une page (à n'importe quelle échelle). */
export function peekPageRender(sourceId: string, index: number): PageLease | null {
  const e = pageCache.get(`${sourceId}:${index}`);
  return e ? lease(e) : null;
}

/** Range un rendu de page (et en tire une vignette s'il en manque une). */
export function storePageRender(sourceId: string, index: number, scale: number, canvas: HTMLCanvasElement): PageLease {
  const key = `${sourceId}:${index}`;
  const old = pageCache.get(key);
  if (old) {
    pageCache.delete(key);
    if (old.leases > 0) old.stale = true;
    else {
      pageBytes -= old.bytes;
      freeCanvas(old.canvas);
    }
  }
  const entry: PageEntry = { canvas, scale, bytes: canvas.width * canvas.height * 4, lastUsed: performance.now(), leases: 0, stale: false };
  pageCache.set(key, entry);
  pageBytes += entry.bytes;
  deriveThumbnail(sourceId, index, canvas);
  const l = lease(entry);
  evictPages();
  notifyMemory();
  return l;
}

/* ------------------------------------------------------------------ */
/* Cache des vignettes                                                 */
/* ------------------------------------------------------------------ */

interface CacheEntry {
  canvas: HTMLCanvasElement;
  bytes: number;
  lastUsed: number;
}

const BUCKETS = [96, 160, 240, 320, 480, 640, 960];
const thumbCache = new Map<string, CacheEntry>();
const inflight = new Map<string, { promise: Promise<HTMLCanvasElement | null>; handle: RenderHandle; waiters: number }>();
let thumbBytes = 0;

function evict() {
  if (thumbBytes <= THUMB_BUDGET_BYTES) return;
  const entries = [...thumbCache.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  for (const [key, entry] of entries) {
    if (thumbBytes <= THUMB_BUDGET_BYTES * 0.8) break;
    thumbCache.delete(key);
    thumbBytes -= entry.bytes;
    freeCanvas(entry.canvas);
  }
}

/** Largeur en pixels arrondie à un palier pour maximiser les réutilisations. */
export function thumbBucket(px: number): number {
  return BUCKETS.find((s) => s >= px) ?? Math.ceil(px / 320) * 320;
}

/** Palier standard : une seule taille sert la barre latérale et la grille. */
const STANDARD_BUCKET = thumbBucket(Math.min(480, 240 * displayDpr()));

function bestThumb(sourceId: string, index: number, bucket: number): CacheEntry | null {
  for (const b of BUCKETS) {
    if (b < bucket * 0.9) continue;
    const e = thumbCache.get(`${sourceId}:${index}:${b}`);
    if (e) return e;
  }
  return null;
}

function putThumb(sourceId: string, index: number, bucket: number, canvas: HTMLCanvasElement): CacheEntry {
  const key = `${sourceId}:${index}:${bucket}`;
  const old = thumbCache.get(key);
  if (old) {
    thumbBytes -= old.bytes;
    freeCanvas(old.canvas);
  }
  const entry: CacheEntry = { canvas, bytes: canvas.width * canvas.height * 4, lastUsed: performance.now() };
  thumbCache.set(key, entry);
  thumbBytes += entry.bytes;
  evict();
  notifyMemory();
  return entry;
}

/** Réduction d'un rendu de page à la largeur d'une vignette (par moitiés : plus net). */
function downscale(src: HTMLCanvasElement, width: number): HTMLCanvasElement {
  let cur: HTMLCanvasElement = src;
  while (cur.width / 2 >= width * 1.1) {
    const half = document.createElement('canvas');
    half.width = Math.max(1, Math.round(cur.width / 2));
    half.height = Math.max(1, Math.round(cur.height / 2));
    const ctx = half.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cur, 0, 0, half.width, half.height);
    if (cur !== src) freeCanvas(cur);
    cur = half;
  }
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(width));
  out.height = Math.max(1, Math.round((cur.height * width) / cur.width));
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cur, 0, 0, out.width, out.height);
  if (cur !== src) freeCanvas(cur);
  return out;
}

function deriveThumbnail(sourceId: string, index: number, canvas: HTMLCanvasElement): void {
  if (bestThumb(sourceId, index, STANDARD_BUCKET) || canvas.width < STANDARD_BUCKET) return;
  try {
    putThumb(sourceId, index, STANDARD_BUCKET, downscale(canvas, STANDARD_BUCKET));
  } catch {
    /* canvas perdu (mémoire) : la vignette sera rendue plus tard */
  }
}

/** Vignette en cache, sans rendu (aperçu immédiat d'une page). */
export function peekThumbnail(sourceId: string, index: number): HTMLCanvasElement | null {
  const e = bestThumb(sourceId, index, 0);
  if (!e) return null;
  e.lastUsed = performance.now();
  return e.canvas;
}

/**
 * Vignette d'une page à une largeur cible (pixels). Les demandes identiques
 * concurrentes sont dédoublonnées ; un rendu de page en cache est réduit au
 * lieu de relancer pdf.js.
 */
export function getThumbnail(
  sourceId: string,
  index: number,
  pageWidthPt: number,
  targetPx: number,
  priority: number = PRIORITY.thumbnail,
): { promise: Promise<HTMLCanvasElement | null>; cached: HTMLCanvasElement | null; cancel(): void } {
  const bucket = Math.max(thumbBucket(targetPx), STANDARD_BUCKET);
  const hit = bestThumb(sourceId, index, thumbBucket(targetPx));
  if (hit) {
    hit.lastUsed = performance.now();
    return { promise: Promise.resolve(hit.canvas), cached: hit.canvas, cancel() {} };
  }
  const page = pageCache.get(`${sourceId}:${index}`);
  if (page && page.canvas.width >= bucket) {
    const entry = putThumb(sourceId, index, bucket, downscale(page.canvas, bucket));
    return { promise: Promise.resolve(entry.canvas), cached: entry.canvas, cancel() {} };
  }
  const key = `${sourceId}:${index}:${bucket}`;
  let pending = inflight.get(key);
  if (!pending) {
    const handle = renderPage(sourceId, index, bucket / pageWidthPt, { priority });
    const promise = handle.promise.then((canvas) => {
      inflight.delete(key);
      return canvas ? putThumb(sourceId, index, bucket, canvas).canvas : null;
    });
    promise.catch(() => inflight.delete(key));
    pending = { promise, handle, waiters: 0 };
    inflight.set(key, pending);
  }
  pending.waiters++;
  const p = pending;
  let released = false;
  return {
    promise: p.promise,
    cached: null,
    cancel() {
      if (released) return;
      released = true;
      p.waiters--;
      // Plus personne n'attend (vignette sortie de l'écran) : rendu abandonné.
      if (p.waiters <= 0) {
        p.handle.cancel();
        if (inflight.get(key) === p) inflight.delete(key);
      }
    },
  };
}

/** Vide les caches d'images (tout, ou ceux d'une source). */
export function clearThumbnails(sourceId?: string): void {
  for (const [key, entry] of thumbCache) {
    if (!sourceId || key.startsWith(`${sourceId}:`)) {
      thumbCache.delete(key);
      thumbBytes -= entry.bytes;
      freeCanvas(entry.canvas);
    }
  }
  for (const [key, entry] of pageCache) {
    if (!sourceId || key.startsWith(`${sourceId}:`)) {
      pageCache.delete(key);
      if (entry.leases > 0) entry.stale = true;
      else {
        pageBytes -= entry.bytes;
        freeCanvas(entry.canvas);
      }
    }
  }
  notifyMemory();
}

// Source fermée (document, aperçu effacé, rendu du diff) : caches purgés.
onRegistryChange(() => {
  const gone = new Set<string>();
  for (const key of pageCache.keys()) {
    const id = key.slice(0, key.lastIndexOf(':'));
    if (!hasPdf(id)) gone.add(id);
  }
  for (const key of thumbCache.keys()) {
    const parts = key.split(':');
    const id = parts.slice(0, -2).join(':');
    if (!hasPdf(id)) gone.add(id);
  }
  for (const id of gone) clearThumbnails(id);
  for (let i = livePages.length - 1; i >= 0; i--) {
    if (!hasPdf(livePages[i].key.slice(0, livePages[i].key.lastIndexOf(':')))) livePages.splice(i, 1);
  }
});

/* ------------------------------------------------------------------ */
/* Mémoire                                                             */
/* ------------------------------------------------------------------ */

const liveCanvases = new Map<object, number>();
const memoryListeners = new Set<() => void>();

function notifyMemory() {
  memoryListeners.forEach((l) => l());
}

/** Déclare (ou retire avec bytes = 0) un canvas affiché, pour la comptabilité mémoire. */
export function trackCanvas(owner: object, bytes: number): void {
  if (bytes > 0) liveCanvases.set(owner, bytes);
  else liveCanvases.delete(owner);
  notifyMemory();
}

export function getRenderMemory(): number {
  let total = thumbBytes + pageBytes;
  for (const b of liveCanvases.values()) total += b;
  return total;
}

export function onMemoryChange(listener: () => void): () => void {
  memoryListeners.add(listener);
  return () => memoryListeners.delete(listener);
}

/** Statistiques de rendu (banc de mesure). */
export function getRenderStats() {
  let liveBytes = 0;
  for (const b of liveCanvases.values()) liveBytes += b;
  return {
    thumbBytes,
    thumbs: thumbCache.size,
    pageBytes,
    pages: pageCache.size,
    liveBytes,
    live: liveCanvases.size,
    livePdfPages: livePages.length,
    queued: queue.length,
    running: runningVisible + runningBackground,
  };
}
