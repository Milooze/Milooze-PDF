/**
 * Import d'un PDF : validation, ouverture pdf.js, relevé des pages et des
 * métadonnées. L'inspection pdf-lib (plus coûteuse) est lancée à part.
 */
import { uid } from '@/lib/id';
import type { PdfInfo, Rotation, SourceDoc, SourcePageInfo } from '@/state/types';
import { normalizeRotation } from './geometry';
import { detectGenerator, emptyInfo } from './generator';
import { destroyPdf, openWithPdfjs, registerPdf, type PasswordPrompt } from './pdfjs';

export interface ImportProgress {
  phase: 'parsing' | 'pages';
  done: number;
  total: number;
}

export interface ImportOptions {
  primary: boolean;
  sourceId?: string;
  password?: string;
  prompt?: PasswordPrompt;
  onProgress?: (p: ImportProgress) => void;
  importedAt?: number;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

export async function importPdfBytes(bytes: Uint8Array, name: string, opts: ImportOptions): Promise<SourceDoc> {
  opts.onProgress?.({ phase: 'parsing', done: 0, total: 1 });
  const { doc, password } = await openWithPdfjs(bytes, { fileName: name, password: opts.password, prompt: opts.prompt });
  const id = opts.sourceId ?? uid('src_');
  try {
    const total = doc.numPages;
    const pages: SourcePageInfo[] = new Array(total);
    const batch = 24;
    for (let start = 0; start < total; start += batch) {
      const slice = await Promise.all(
        Array.from({ length: Math.min(batch, total - start) }, (_, k) => doc.getPage(start + k + 1)),
      );
      slice.forEach((page, k) => {
        const view = page.view as [number, number, number, number];
        const rotate = normalizeRotation(page.rotate) as Rotation;
        const w = view[2] - view[0];
        const h = view[3] - view[1];
        pages[start + k] = {
          width: rotate % 180 === 0 ? w : h,
          height: rotate % 180 === 0 ? h : w,
          view,
          rotate,
        };
      });
      opts.onProgress?.({ phase: 'pages', done: Math.min(total, start + batch), total });
    }
    const meta = await doc.getMetadata().catch(() => null);
    const raw = (meta?.info ?? {}) as Record<string, unknown>;
    const info: PdfInfo = {
      ...emptyInfo(),
      title: str(raw.Title),
      author: str(raw.Author),
      producer: str(raw.Producer),
      creator: str(raw.Creator),
      pdfVersion: str(raw.PDFFormatVersion),
      hasForms: raw.IsAcroFormPresent === true,
    };
    info.generator = detectGenerator(info.creator, info.producer);
    registerPdf(id, doc, bytes, password);
    return {
      id,
      name,
      size: bytes.byteLength,
      pageCount: total,
      pages,
      encrypted: Boolean(raw.EncryptFilterName) || password !== undefined,
      editable: !(Boolean(raw.EncryptFilterName) || password !== undefined),
      primary: opts.primary,
      info,
      importedAt: opts.importedAt ?? Date.now(),
    };
  } catch (err) {
    await destroyPdf(doc);
    throw err;
  }
}

/** Complète les informations d'une source par une inspection pdf-lib. */
export async function completeInspection(source: SourceDoc, bytes: Uint8Array): Promise<Partial<SourceDoc>> {
  try {
    const { inspectPdf } = await import('./inspect');
    const result = await inspectPdf(bytes);
    return {
      encrypted: source.encrypted || result.encrypted,
      editable: !(source.encrypted || result.encrypted),
      info: {
        ...source.info,
        outputIntent: result.outputIntent,
        nonEmbeddedFonts: result.nonEmbeddedFonts,
        hasForms: source.info.hasForms || result.hasForms,
        inspected: true,
      },
    };
  } catch {
    // pdf-lib ne sait pas lire certains PDF que pdf.js affiche : l'export
    // basculera alors sur la recomposition en image.
    return { editable: false, info: { ...source.info, inspected: true } };
  }
}
