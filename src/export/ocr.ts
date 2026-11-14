/**
 * Reconnaissance optique (tesseract.js) : produit, pour une page rendue, la
 * liste des mots avec leur boîte en points (espace de base de la page).
 * Le moteur et les modèles de langue sont téléchargés à la première utilisation.
 */
import type { Worker } from 'tesseract.js';
import { getPage } from '@/engine/pdfjs';
import { renderPage } from '@/engine/render';

export interface OcrWord {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Ligne de base (points, y vers le bas). */
  baseline: number;
  confidence: number;
  /** Haut et bas de la ligne reconnue qui contient le mot (points), si connus. */
  lineTop?: number;
  lineBottom?: number;
}

const OCR_SCALE = 300 / 72;

let workerPromise: Promise<Worker> | null = null;
let workerLang = '';

async function getWorker(lang: string, onStatus?: (s: string, p: number) => void): Promise<Worker> {
  if (workerPromise && workerLang === lang) return workerPromise;
  if (workerPromise) {
    const old = await workerPromise.catch(() => null);
    await old?.terminate().catch(() => undefined);
  }
  workerLang = lang;
  // Ressources auto-hébergées (copiées au build) : l'OCR fonctionne hors ligne.
  const asset = (path: string) => new URL(path, document.baseURI).href;
  workerPromise = import('tesseract.js').then(({ createWorker }) =>
    createWorker(lang.split('+'), 1, {
      workerPath: asset('./tesseract/worker.min.js'),
      corePath: asset('./tesseract/core/'),
      langPath: asset('./tesseract/lang'),
      workerBlobURL: false,
      gzip: true,
      logger: (m) => {
        if (m.status && typeof m.progress === 'number') onStatus?.(m.status, m.progress);
      },
    }),
  );
  workerPromise.catch(() => {
    workerPromise = null;
  });
  return workerPromise;
}

export async function terminateOcr(): Promise<void> {
  if (!workerPromise) return;
  const w = await workerPromise.catch(() => null);
  workerPromise = null;
  await w?.terminate().catch(() => undefined);
}

/** Reconnaît le texte d'un canvas rendu ; `pageWidthPt` sert à convertir les pixels en points. */
export async function ocrCanvas(
  canvas: HTMLCanvasElement,
  pageWidthPt: number,
  lang: string,
  onStatus?: (s: string, p: number) => void,
): Promise<OcrWord[]> {
  const worker = await getWorker(lang, onStatus);
  const { data } = await worker.recognize(canvas, {}, { blocks: true, text: false });
  const words: OcrWord[] = [];
  const k = canvas.width / pageWidthPt;
  for (const block of data.blocks ?? []) {
    for (const para of block.paragraphs) {
      for (const line of para.lines) {
        const baseAt = (x: number) => {
          const { x0, y0, x1, y1 } = line.baseline;
          if (x1 === x0) return y0;
          return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
        };
        for (const w of line.words) {
          const text = w.text.trim();
          // Un mot douteux vaut mieux qu'un trou dans la ligne : seuil bas (le texte reste corrigeable).
          if (!text || w.confidence < 20) continue;
          const { x0, y0, x1, y1 } = w.bbox;
          words.push({
            text,
            x: x0 / k,
            y: y0 / k,
            w: (x1 - x0) / k,
            h: (y1 - y0) / k,
            baseline: Math.min(y1, Math.max(y0, baseAt((x0 + x1) / 2))) / k,
            confidence: w.confidence,
            lineTop: line.bbox.y0 / k,
            lineBottom: line.bbox.y1 / k,
          });
        }
      }
    }
  }
  return words;
}

export async function ocrSourcePage(
  sourceId: string,
  index: number,
  lang: string,
  onStatus?: (s: string, p: number) => void,
): Promise<OcrWord[]> {
  const handle = renderPage(sourceId, index, OCR_SCALE);
  const canvas = await handle.promise;
  if (!canvas) return [];
  try {
    const viewport = (await getPage(sourceId, index)).getViewport({ scale: 1 });
    return await ocrCanvas(canvas, viewport.width, lang, onStatus);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
