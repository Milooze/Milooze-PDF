/**
 * Signets : reprise du plan d'un PDF (ouverture, insertion) et ajout depuis
 * la page affichée, titre proposé à partir de son premier titre.
 */
import { readOutline, type OutlineEntry } from '@/engine/links';
import { getPdf } from '@/engine/pdfjs';
import { extractPageText } from '@/engine/text';
import { uid } from '@/lib/id';
import { addBookmark, appendBookmarks } from './commands';
import { getDoc } from './documentStore';
import type { Bookmark, PageModel } from './types';

/** Signets d'une source, rattachés aux pages du document qui la montrent. */
export async function importedBookmarks(sourceId: string, pages: PageModel[]): Promise<Bookmark[]> {
  let entries: OutlineEntry[];
  try {
    entries = await readOutline(getPdf(sourceId));
  } catch {
    return [];
  }
  const pageOf = new Map<number, string>();
  for (const p of pages) if (p.source?.sourceId === sourceId && !pageOf.has(p.source.index)) pageOf.set(p.source.index, p.id);
  const convert = (items: OutlineEntry[]): Bookmark[] =>
    items.flatMap((e) => {
      const children = convert(e.children);
      const pageId = e.pageIndex !== null ? pageOf.get(e.pageIndex) : undefined;
      // Destination introuvable : le signet prend la page de son premier enfant, ou disparaît.
      const target = pageId ?? children[0]?.pageId;
      if (!target) return children;
      return [{ id: uid('bm_'), title: e.title, pageId: target, ...(pageId && e.top !== undefined ? { top: Math.round(e.top * 10) / 10 } : {}), ...(children.length ? { children } : {}) }];
    });
  return convert(entries);
}

/** Signets d'un PDF inséré, regroupés sous un signet au nom du fichier. */
export async function importInsertedBookmarks(sourceId: string, fileName: string): Promise<void> {
  const doc = getDoc();
  if (!doc) return;
  const items = await importedBookmarks(sourceId, doc.pages);
  if (!items.length) return;
  const first = doc.pages.find((p) => p.source?.sourceId === sourceId);
  if (!first) return;
  appendBookmarks([{ id: uid('bm_'), title: fileName.replace(/\.pdf$/i, ''), pageId: first.id, children: items }]);
}

/** Titre proposé pour un signet : premier bloc en gros caractères de la page, sinon « Page n ». */
export async function suggestBookmarkTitle(page: PageModel, pageNumber: number): Promise<string> {
  if (!page.source) return `Page ${pageNumber}`;
  const text = await extractPageText(page.source.sourceId, page.source.index).catch(() => null);
  const blocks = (text?.blocks ?? []).filter((b) => b.text.trim().length >= 3);
  if (!blocks.length) return `Page ${pageNumber}`;
  const biggest = Math.max(...blocks.map((b) => b.size));
  const title = blocks.find((b) => b.size >= biggest * 0.95) ?? blocks[0];
  const t = title.text.replace(/\s+/g, ' ').trim();
  return t.length > 70 ? `${t.slice(0, 67)}…` : t;
}

/** Ajoute un signet sur une page (titre proposé) ; renvoie son identifiant. */
export async function addBookmarkForPage(pageId: string): Promise<string | null> {
  const doc = getDoc();
  const index = doc?.pages.findIndex((p) => p.id === pageId) ?? -1;
  if (!doc || index < 0) return null;
  const title = await suggestBookmarkTitle(doc.pages[index], index + 1);
  return addBookmark(pageId, title);
}
