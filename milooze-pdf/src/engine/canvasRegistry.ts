/**
 * Registre des canvas affichés (un par page visible) : permet d'échantillonner
 * les couleurs du rendu (couleur du texte, du fond) et de détecter les marges.
 */
interface Entry {
  canvas: HTMLCanvasElement;
  /** Pixels du canvas par point, en espace de base. */
  scale: number;
}

const entries = new Map<string, Entry>();

export function registerPageCanvas(pageId: string, canvas: HTMLCanvasElement, scale: number): void {
  entries.set(pageId, { canvas, scale });
}

export function unregisterPageCanvas(pageId: string, canvas: HTMLCanvasElement): void {
  if (entries.get(pageId)?.canvas === canvas) entries.delete(pageId);
}

export function getPageCanvas(pageId: string): Entry | null {
  return entries.get(pageId) ?? null;
}

/**
 * Boîte du contenu « encré » d'un canvas (pixels non blancs), en points.
 * Sert au recadrage automatique des marges blanches.
 */
export function detectContentBounds(
  entry: Entry,
  threshold = 245,
): { x: number; y: number; w: number; h: number } | null {
  const { canvas, scale } = entry;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || !canvas.width || !canvas.height) return null;
  const step = Math.max(1, Math.floor(Math.min(canvas.width, canvas.height) / 600));
  let data: Uint8ClampedArray;
  try {
    data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  } catch {
    return null;
  }
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let y = 0; y < canvas.height; y += step) {
    for (let x = 0; x < canvas.width; x += step) {
      const i = (y * canvas.width + x) * 4;
      if (data[i] < threshold || data[i + 1] < threshold || data[i + 2] < threshold) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (!Number.isFinite(x0)) return null;
  return { x: x0 / scale, y: y0 / scale, w: (x1 - x0 + step) / scale, h: (y1 - y0 + step) / scale };
}
