/**
 * Ordonnanceur de rendu pdf.js : file à priorités avec concurrence bornée,
 * annulation des rendus obsolètes, cache LRU des vignettes et comptabilité
 * mémoire (affichée dans la barre d'état).
 */
import { pdfjs, getPage, type PDFPageProxy } from './pdfjs';

const MAX_CONCURRENCY = 3;
/** Plafond de pixels par canvas (au-delà, la netteté est plafonnée). */
export const MAX_CANVAS_PIXELS = 20_000_000;
const THUMB_BUDGET_BYTES = 160 * 1024 * 1024;

export const PRIORITY = { visible: 0, thumbnail: 1, prefetch: 2, background: 3 } as const;

interface Job {
  priority: number;
  seq: number;
  start: () => Promise<void>;
  started: boolean;
}

let seq = 0;
let running = 0;
const queue: Job[] = [];

function pump() {
  while (running < MAX_CONCURRENCY && queue.length) {
    queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
    const job = queue.shift()!;
    job.started = true;
    running++;
    job.start().finally(() => {
      running--;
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

/**
 * Rend une page dans un canvas hors écran. `scale` = pixels du canvas par point.
 * La promesse résout `null` si le rendu est annulé.
 */
export function renderPage(sourceId: string, index: number, scale: number, opts: RenderOptions = {}): RenderHandle {
  let cancelled = false;
  let task: ReturnType<PDFPageProxy['render']> | null = null;
  let resolveOut!: (c: HTMLCanvasElement | null) => void;
  let rejectOut!: (e: unknown) => void;
  const promise = new Promise<HTMLCanvasElement | null>((res, rej) => {
    resolveOut = res;
    rejectOut = rej;
  });
  const job: Job = {
    priority: opts.priority ?? PRIORITY.visible,
    seq: seq++,
    started: false,
    start: async () => {
      if (cancelled) return resolveOut(null);
      try {
        const page = await getPage(sourceId, index);
        if (cancelled) return resolveOut(null);
        const base = page.getViewport({ scale: 1, rotation: opts.rotation ?? page.rotate });
        const effective = clampScale(base.width, base.height, scale);
        const viewport = page.getViewport({ scale: effective, rotation: opts.rotation ?? page.rotate });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        task = page.render({
          canvas,
          viewport,
          background: '#ffffff',
          annotationMode: pdfjs.AnnotationMode.ENABLE,
        });
        await task.promise;
        resolveOut(cancelled ? null : canvas);
      } catch (err) {
        const name = (err as { name?: string })?.name;
        if (cancelled || name === 'RenderingCancelledException') resolveOut(null);
        else rejectOut(err);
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
/* Cache des vignettes                                                 */
/* ------------------------------------------------------------------ */

interface CacheEntry {
  canvas: HTMLCanvasElement;
  bytes: number;
  lastUsed: number;
}

const thumbCache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<HTMLCanvasElement | null>>();
let thumbBytes = 0;

function evict() {
  if (thumbBytes <= THUMB_BUDGET_BYTES) return;
  const entries = [...thumbCache.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  for (const [key, entry] of entries) {
    if (thumbBytes <= THUMB_BUDGET_BYTES * 0.8) break;
    thumbCache.delete(key);
    thumbBytes -= entry.bytes;
    entry.canvas.width = 0;
    entry.canvas.height = 0;
  }
}

/** Largeur en pixels arrondie à un palier pour maximiser les réutilisations. */
export function thumbBucket(px: number): number {
  const steps = [96, 160, 240, 320, 480, 640, 960];
  return steps.find((s) => s >= px) ?? Math.ceil(px / 320) * 320;
}

/**
 * Vignette d'une page à une largeur cible (pixels). Les demandes identiques
 * concurrentes sont dédoublonnées.
 */
export function getThumbnail(
  sourceId: string,
  index: number,
  pageWidthPt: number,
  targetPx: number,
  priority: number = PRIORITY.thumbnail,
): { promise: Promise<HTMLCanvasElement | null>; cached: HTMLCanvasElement | null; cancel(): void } {
  const bucket = thumbBucket(targetPx);
  const key = `${sourceId}:${index}:${bucket}`;
  const hit = thumbCache.get(key);
  if (hit) {
    hit.lastUsed = performance.now();
    return { promise: Promise.resolve(hit.canvas), cached: hit.canvas, cancel() {} };
  }
  let pending = inflight.get(key);
  let handle: RenderHandle | null = null;
  if (!pending) {
    handle = renderPage(sourceId, index, bucket / pageWidthPt, { priority });
    pending = handle.promise.then((canvas) => {
      inflight.delete(key);
      if (canvas) {
        const bytes = canvas.width * canvas.height * 4;
        thumbCache.set(key, { canvas, bytes, lastUsed: performance.now() });
        thumbBytes += bytes;
        evict();
        notifyMemory();
      }
      return canvas;
    });
    pending.catch(() => inflight.delete(key));
    inflight.set(key, pending);
  }
  return {
    promise: pending,
    cached: null,
    cancel() {
      // On n'annule que si personne d'autre n'attend ce rendu.
      if (handle) handle.cancel();
    },
  };
}

export function clearThumbnails(sourceId?: string): void {
  for (const [key, entry] of thumbCache) {
    if (!sourceId || key.startsWith(`${sourceId}:`)) {
      thumbCache.delete(key);
      thumbBytes -= entry.bytes;
    }
  }
  notifyMemory();
}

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
  let total = thumbBytes;
  for (const b of liveCanvases.values()) total += b;
  return total;
}

export function onMemoryChange(listener: () => void): () => void {
  memoryListeners.add(listener);
  return () => memoryListeners.delete(listener);
}
