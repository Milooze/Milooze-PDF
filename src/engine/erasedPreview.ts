/**
 * Aperçu de l'effacement natif : la page source est réécrite (copie isolée,
 * glyphes des blocs remplacés retirés du flux de contenu) et ouverte dans
 * pdf.js, pour que l'éditeur, les vignettes et l'export montrent exactement la
 * même page. Les masques de couleur ne servent plus que de repli.
 *
 * Les pages effacées sont mises en cache par contenu (source, page, fragments
 * effacés) et libérées quand plus aucune vue ne les affiche.
 */
import { PDFDocument } from 'pdf-lib';
import { create } from 'zustand';
import type { PageModel, PageSourceRef, SourceDoc, TextElement } from '@/state/types';
import { erasePage } from './content/pageContent';
import { isNativeEdit, nativeEraseSucceeded, textEraseTargets } from './eraseTargets';
import { getPdfBytes, hasPdf, onRegistryChange, openWithPdfjs, registerPdf, releasePdf } from './pdfjs';
import { extractPageText } from './text';

export interface ErasedPage {
  source: PageSourceRef;
  /** Blocs dont les glyphes d'origine ont bien été retirés. */
  erased: ReadonlySet<string>;
}

interface Entry {
  key: string;
  baseId: string;
  promise: Promise<ErasedPage | null>;
  result?: ErasedPage | null;
  refs: number;
  lastUsed: number;
}

export type EraseStatus = 'native' | 'cover';

/** Résultat du dernier effacement calculé, par bloc (inspecteur). */
export const useEraseStatus = create<{ status: Record<string, EraseStatus> }>()(() => ({ status: {} }));

function publish(page: PageModel, erased: ReadonlySet<string>): void {
  const next = { ...useEraseStatus.getState().status };
  for (const el of nativeEdits(page)) next[el.id] = erased.has(el.id) ? 'native' : 'cover';
  useEraseStatus.setState({ status: next });
}

const MAX_IDLE = 12;
const cache = new Map<string, Entry>();
const sourceDocs = new Map<string, Promise<PDFDocument>>();
let seq = 0;

function loadSourceDoc(sourceId: string): Promise<PDFDocument> {
  let p = sourceDocs.get(sourceId);
  if (!p) {
    p = PDFDocument.load(getPdfBytes(sourceId), { updateMetadata: false });
    p.catch(() => sourceDocs.delete(sourceId));
    sourceDocs.set(sourceId, p);
  }
  return p;
}

/** Blocs natifs de la page dont les glyphes doivent disparaître. */
export function nativeEdits(page: PageModel): TextElement[] {
  return page.elements.filter((e): e is TextElement => e.type === 'text' && isNativeEdit(e));
}

/**
 * Clé de l'aperçu : elle ne dépend que des fragments effacés, pas du texte
 * saisi, pour ne pas réécrire la page à chaque frappe.
 */
export function erasedKey(page: PageModel): string | null {
  if (!page.source) return null;
  const edits = nativeEdits(page);
  if (!edits.length) return null;
  const parts = edits.map((e) => `${e.id}=${[...e.origin!.itemIndices].sort((a, b) => a - b).join(',')}`).sort();
  return `${page.source.sourceId}#${page.source.index}|${parts.join(';')}`;
}

/**
 * Un aperçu calculé pour `previous` reste juste pour `current` si tous ses
 * blocs effacés sont toujours là, à l'identique (on n'efface jamais trop).
 */
export function keyCovers(current: string, previous: string): boolean {
  const [base, parts] = current.split('|');
  const [prevBase, prevParts] = previous.split('|');
  if (base !== prevBase) return false;
  const now = new Set(parts.split(';'));
  return prevParts.split(';').every((p) => now.has(p));
}

async function build(page: PageModel, info: SourceDoc): Promise<ErasedPage | null> {
  const src = page.source!;
  const pageInfo = info.pages[src.index];
  if (!info.editable || !pageInfo) return null;
  const text = await extractPageText(src.sourceId, src.index);
  const targets = textEraseTargets(page, text, pageInfo);
  if (!targets.length) return null;
  const srcDoc = await loadSourceDoc(src.sourceId);
  const out = await PDFDocument.create({ updateMetadata: false });
  const [copy] = await out.copyPages(srcDoc, [src.index]);
  out.addPage(copy);
  const result = erasePage(copy, targets, { compress: false });
  const erased = new Set(nativeEdits(page).filter((el) => nativeEraseSucceeded(el, result)).map((el) => el.id));
  if (!result.changed || !erased.size) return { source: src, erased: new Set() };
  const bytes = await out.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
  const { doc } = await openWithPdfjs(bytes, { fileName: info.name });
  const id = `erased:${++seq}`;
  registerPdf(id, doc, bytes, undefined, { derived: true });
  return { source: { sourceId: id, index: 0 }, erased };
}

function evict(): void {
  const idle = [...cache.values()].filter((e) => e.refs === 0).sort((a, b) => a.lastUsed - b.lastUsed);
  for (const e of idle.slice(0, Math.max(0, idle.length - MAX_IDLE))) drop(e);
}

function drop(e: Entry): void {
  cache.delete(e.key);
  void e.promise.then((r) => {
    if (r && r.source.sourceId.startsWith('erased:')) void releasePdf(r.source.sourceId);
  });
}

/**
 * Prend une référence sur l'aperçu effacé d'une page (à rendre avec
 * `releaseErased`). Renvoie null si la page n'a aucun bloc natif.
 */
export function acquireErased(page: PageModel, info: SourceDoc | undefined): { key: string; entry: Promise<ErasedPage | null>; peek(): ErasedPage | null | undefined } | null {
  const key = erasedKey(page);
  if (!key || !info) return null;
  let e = cache.get(key);
  if (!e) {
    const entry: Entry = { key, baseId: page.source!.sourceId, refs: 0, lastUsed: performance.now(), promise: null as never };
    entry.promise = build(page, info).then(
      (r) => {
        entry.result = r;
        publish(page, r?.erased ?? new Set());
        return r;
      },
      (err) => {
        console.warn('Aperçu de l’effacement natif indisponible', err);
        entry.result = null;
        publish(page, new Set());
        return null;
      },
    );
    cache.set(key, entry);
    e = entry;
  }
  e.refs++;
  e.lastUsed = performance.now();
  const entry = e;
  return { key, entry: e.promise, peek: () => entry.result };
}

export function releaseErased(key: string): void {
  const e = cache.get(key);
  if (!e) return;
  e.refs = Math.max(0, e.refs - 1);
  e.lastUsed = performance.now();
  if (e.refs === 0) evict();
}

/** Purge les aperçus dont la source a été fermée. */
onRegistryChange(() => {
  for (const id of [...sourceDocs.keys()]) if (!hasPdf(id)) sourceDocs.delete(id);
  for (const e of [...cache.values()]) {
    const derived = e.result?.source.sourceId;
    if (!hasPdf(e.baseId) || (derived?.startsWith('erased:') && !hasPdf(derived))) drop(e);
  }
});
