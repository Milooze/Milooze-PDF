/**
 * Polices converties par pdf.js : pour afficher une police Type 1 ou CFF nue,
 * pdf.js la convertit en OpenType. Une instance pdf.js dédiée, ouverte avec
 * `fontExtraProperties`, garde ces conversions pour qu'on les réutilise à
 * l'édition (« Exact Match »). Elle est fermée après quelques minutes
 * d'inactivité.
 */
import type { ConvertedProgram } from './pdfFonts';
import { destroyPdf, getPdfBytes, getPdfPassword, openWithPdfjs, pdfjs, type PDFDocumentProxy } from './pdfjs';

interface Entry {
  doc: Promise<PDFDocumentProxy>;
  timer: ReturnType<typeof setTimeout> | null;
}

const IDLE_MS = 3 * 60_000;
const instances = new Map<string, Entry>();

function fontDocument(sourceId: string): Promise<PDFDocumentProxy> {
  let entry = instances.get(sourceId);
  if (!entry) {
    const doc = openWithPdfjs(getPdfBytes(sourceId), { fileName: 'polices', password: getPdfPassword(sourceId), fontExtraProperties: true }).then((r) => r.doc);
    entry = { doc, timer: null };
    instances.set(sourceId, entry);
    doc.catch(() => instances.delete(sourceId));
  }
  if (entry.timer) clearTimeout(entry.timer);
  const current = entry;
  entry.timer = setTimeout(() => {
    instances.delete(sourceId);
    void current.doc.then(destroyPdf, () => undefined);
  }, IDLE_MS);
  return entry.doc;
}

interface PdfjsFont {
  name?: string;
  data?: Uint8Array | null;
  toFontChar?: Map<number, number> | ArrayLike<number>;
  defaultEncoding?: ArrayLike<string | undefined>;
  isType3Font?: boolean;
  missingFile?: boolean;
}

/**
 * Programme converti de la police de la page `pageIndex` dont le nom obtient
 * le meilleur score (voir `fontNameScore`), ou null.
 */
export function convertedProgram(sourceId: string, pageIndex: number, score: (pdfjsName: string | undefined) => number): Promise<ConvertedProgram | null> {
  return (async () => {
    const doc = await fontDocument(sourceId);
    const page = await doc.getPage(pageIndex + 1);
    try {
      const ops = await page.getOperatorList();
      const names = new Set<string>();
      ops.fnArray.forEach((fn, i) => {
        if (fn === pdfjs.OPS.setFont) names.add((ops.argsArray[i] as [string])[0]);
      });
      let best: PdfjsFont | null = null;
      let bestScore = 0;
      for (const name of names) {
        let font: PdfjsFont | null;
        try {
          font = await new Promise<PdfjsFont>((resolve, reject) => page.commonObjs.get(name, resolve, reject));
        } catch {
          font = null;
        }
        if (!font?.data || font.isType3Font || font.missingFile) continue;
        const s = score(font.name);
        if (s > bestScore) {
          best = font;
          bestScore = s;
        }
      }
      if (!best?.data) return null;
      return { data: new Uint8Array(best.data), toFontChar: best.toFontChar ?? new Map(), defaultEncoding: best.defaultEncoding };
    } finally {
      page.cleanup();
    }
  })();
}
