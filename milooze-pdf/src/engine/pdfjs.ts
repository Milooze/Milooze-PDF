/**
 * Accès centralisé à pdf.js : initialisation du worker, registre des documents
 * ouverts et chargement robuste (mot de passe, fichiers corrompus).
 */
import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PdfError, classifyPdfjsError, validatePdfBytes } from './errors';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export { pdfjs };
export type { PDFDocumentProxy, PDFPageProxy };

function assetUrl(path: string): string {
  if (typeof document === 'undefined') return path;
  return new URL(path, document.baseURI).href;
}

export type PasswordPrompt = (fileName: string, reason: 'need' | 'incorrect') => Promise<string | null>;

export interface OpenOptions {
  fileName: string;
  password?: string;
  prompt?: PasswordPrompt;
  /** Garde les polices converties par pdf.js (réutilisation des polices Type 1 / CFF). */
  fontExtraProperties?: boolean;
}

/** Ouvre des octets PDF avec pdf.js. Les octets sont copiés (pdf.js transfère le buffer au worker). */
export async function openWithPdfjs(
  bytes: Uint8Array,
  opts: OpenOptions,
): Promise<{ doc: PDFDocumentProxy; password?: string }> {
  validatePdfBytes(bytes);
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    password: opts.password,
    cMapUrl: assetUrl('./pdfjs/cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: assetUrl('./pdfjs/standard_fonts/'),
    wasmUrl: assetUrl('./pdfjs/wasm/'),
    iccUrl: assetUrl('./pdfjs/iccs/'),
    enableXfa: false,
    stopAtErrors: false,
    fontExtraProperties: opts.fontExtraProperties === true,
  });
  let cancelled = false;
  let usedPassword = opts.password;
  task.onPassword = (update: (pw: string) => void, reason: number) => {
    const why = reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD ? 'incorrect' : 'need';
    if (!opts.prompt) {
      cancelled = true;
      void task.destroy();
      return;
    }
    opts.prompt(opts.fileName, why).then(
      (pw) => {
        if (pw === null) {
          cancelled = true;
          void task.destroy();
        } else {
          usedPassword = pw;
          update(pw);
        }
      },
      () => {
        cancelled = true;
        void task.destroy();
      },
    );
  };
  try {
    const doc = await task.promise;
    if (doc.numPages < 1) {
      await destroyPdf(doc);
      throw new PdfError('no-pages');
    }
    return { doc, password: usedPassword };
  } catch (err) {
    if (cancelled) throw new PdfError('password-cancelled');
    throw classifyPdfjsError(err);
  }
}

/** Libère un document pdf.js (worker, polices, caches). */
export function destroyPdf(doc: PDFDocumentProxy): Promise<void> {
  return doc.loadingTask.destroy().catch(() => undefined);
}

/* ------------------------------------------------------------------ */
/* Registre                                                            */
/* ------------------------------------------------------------------ */

interface Entry {
  doc: PDFDocumentProxy;
  bytes: Uint8Array;
  password?: string;
  pages: Map<number, Promise<PDFPageProxy>>;
  /** Document dérivé (aperçu d'effacement) : hors du décompte mémoire des sources. */
  derived: boolean;
}

const registry = new Map<string, Entry>();
const listeners = new Set<() => void>();

export function registerPdf(id: string, doc: PDFDocumentProxy, bytes: Uint8Array, password?: string, opts: { derived?: boolean } = {}): void {
  const previous = registry.get(id);
  if (previous && previous.doc !== doc) void destroyPdf(previous.doc);
  registry.set(id, { doc, bytes, password, pages: new Map(), derived: !!opts.derived });
  listeners.forEach((l) => l());
}

export function hasPdf(id: string): boolean {
  return registry.has(id);
}

export function getPdf(id: string): PDFDocumentProxy {
  const entry = registry.get(id);
  if (!entry) throw new Error(`Document source inconnu : ${id}`);
  return entry.doc;
}

export function getPdfBytes(id: string): Uint8Array {
  const entry = registry.get(id);
  if (!entry) throw new Error(`Document source inconnu : ${id}`);
  return entry.bytes;
}

export function getPdfPassword(id: string): string | undefined {
  return registry.get(id)?.password;
}

export function getPage(id: string, index: number): Promise<PDFPageProxy> {
  const entry = registry.get(id);
  if (!entry) return Promise.reject(new Error(`Document source inconnu : ${id}`));
  let p = entry.pages.get(index);
  if (!p) {
    p = entry.doc.getPage(index + 1);
    p.catch(() => entry.pages.delete(index));
    entry.pages.set(index, p);
  }
  return p;
}

export async function releasePdf(id: string): Promise<void> {
  const entry = registry.get(id);
  if (!entry) return;
  registry.delete(id);
  listeners.forEach((l) => l());
  await destroyPdf(entry.doc);
}

export async function releaseAllPdfs(except: string[] = []): Promise<void> {
  await Promise.all([...registry.keys()].filter((id) => !except.includes(id)).map((id) => releasePdf(id)));
}

export function onRegistryChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function totalSourceBytes(): number {
  let total = 0;
  for (const e of registry.values()) if (!e.derived) total += e.bytes.byteLength;
  return total;
}
