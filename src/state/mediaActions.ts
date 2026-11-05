/**
 * Insertion d'images et de signatures sur la page active.
 */
import { pickFiles, readFileAsDataUrl } from '@/lib/download';
import { addElement } from './commands';
import { getDoc } from './documentStore';
import { createImage, createInk } from './factories';
import type { SavedSignature } from './settingsStore';
import { authorName } from './settingsStore';
import { toast } from './toastStore';
import type { PageModel } from './types';
import { useUiStore } from './uiStore';

function activePage(): PageModel | null {
  const doc = getDoc();
  if (!doc) return null;
  const id = useUiStore.getState().activePageId;
  return doc.pages.find((p) => p.id === id) ?? doc.pages[0] ?? null;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image illisible ou format non pris en charge'));
    img.src = src;
  });
}

/** Normalise toute image (WebP, GIF, SVG…) en PNG ou JPEG, formats incorporables en PDF. */
async function toEmbeddable(file: File): Promise<{ dataUrl: string; mime: 'image/png' | 'image/jpeg'; width: number; height: number }> {
  const original = await readFileAsDataUrl(file);
  const img = await loadImage(original);
  const width = img.naturalWidth || 300;
  const height = img.naturalHeight || 150;
  if (file.type === 'image/png' || file.type === 'image/jpeg') {
    return { dataUrl: original, mime: file.type, width, height };
  }
  const maxSide = 2400;
  const k = Math.min(1, maxSide / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * k));
  canvas.height = Math.max(1, Math.round(height * k));
  canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
  return { dataUrl: canvas.toDataURL('image/png'), mime: 'image/png', width: canvas.width, height: canvas.height };
}

export async function insertImageFile(file: File, page: PageModel | null = activePage()): Promise<void> {
  if (!page) return;
  try {
    const img = await toEmbeddable(file);
    const maxW = page.width * 0.4;
    const maxH = page.height * 0.3;
    const k = Math.min(maxW / img.width, maxH / img.height, 1);
    const w = img.width * k;
    const h = img.height * k;
    addElement(page.id, createImage({ x: (page.width - w) / 2, y: (page.height - h) / 2, w, h }, authorName(), img), 'Insérer une image');
    useUiStore.getState().setTool('select');
  } catch (err) {
    toast.error('Insertion impossible', err instanceof Error ? err.message : String(err));
  }
}

export async function insertImageFromPicker(): Promise<void> {
  const [file] = await pickFiles('image/png,image/jpeg,image/webp,image/gif,image/svg+xml');
  if (file) await insertImageFile(file);
}

/** Place une signature (tracés normalisés) en bas à droite de la page active. */
export function placeSignature(sig: Pick<SavedSignature, 'strokes' | 'aspect' | 'color' | 'width'>): void {
  const page = activePage();
  if (!page) return;
  const w = Math.min(170, page.width * 0.3);
  const h = w / Math.max(0.2, sig.aspect);
  const x = page.width - w - 56;
  const y = Math.max(24, page.height - h - 96);
  const strokes = sig.strokes.map((s) => s.points.map(([px, py], i) => ({ x: x + px * w, y: y + py * h, p: s.pressures?.[i] })));
  const ink = createInk(strokes, authorName(), { color: sig.color, width: sig.width, signature: true });
  if (!ink) return;
  addElement(page.id, ink, 'Signer');
  useUiStore.getState().setTool('select');
  useUiStore.getState().scrollToPage(page.id);
}
