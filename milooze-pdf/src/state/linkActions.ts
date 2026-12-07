/**
 * Adresses web et courriels écrits dans le texte du PDF, rendus cliquables en
 * une fois (une zone de lien par adresse, sur sa ligne).
 */
import type { Draft } from 'immer';
import { rectsIntersect } from '@/engine/geometry';
import { findUrls } from '@/engine/links';
import { extractPageText } from '@/engine/text';
import { apply } from './commands';
import { getDoc } from './documentStore';
import { createLink } from './factories';
import { authorName } from './settingsStore';
import { toast } from './toastStore';
import type { LinkElement, PageModel, Rect } from './types';

let ctx2d: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null | undefined;

/** Largeur d'un texte dans une police CSS (0 hors navigateur : repli au prorata des caractères). */
function measureWith(font: string): (t: string) => number {
  if (ctx2d === undefined) {
    try {
      ctx2d = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1).getContext('2d') : typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
    } catch {
      ctx2d = null;
    }
  }
  const c = ctx2d;
  if (!c) return () => 0;
  return (t) => {
    c.font = font;
    return c.measureText(t).width;
  };
}

/** Adresses d'une page qui n'ont pas encore de lien. */
export async function unlinkedUrls(page: PageModel): Promise<{ rect: Rect; url: string }[]> {
  if (!page.source) return [];
  const text = await extractPageText(page.source.sourceId, page.source.index).catch(() => null);
  if (!text) return [];
  const existing = page.elements.filter((e) => e.type === 'link').map((e) => e.rect);
  const generic = new Map(text.fragments.map((f) => [f.fontName, f.genericFamily]));
  const out: { rect: Rect; url: string }[] = [];
  for (const line of text.lines) {
    const len = line.text.length;
    if (!len) continue;
    // Position mesurée avec une police de même famille, ramenée à la largeur réelle de la ligne.
    const width = measureWith(`${line.size}px ${generic.get(line.fontName) ?? 'sans-serif'}`);
    const full = width(line.text) || len;
    const at = (i: number) => line.rect.x + (line.rect.w * (width(line.text.slice(0, i)) || i)) / full;
    for (const u of findUrls(line.text)) {
      const x0 = at(u.start);
      const x1 = at(u.end);
      const rect = { x: x0 - 1, y: line.rect.y - 1, w: x1 - x0 + 2, h: line.rect.h + 2 };
      if (existing.some((r) => rectsIntersect(r, rect))) continue;
      out.push({ rect, url: u.url });
    }
  }
  return out;
}

/** Rend cliquables les adresses des pages données (toutes par défaut), en une étape annulable. */
export async function linkUrls(pageIds?: string[]): Promise<number> {
  const doc = getDoc();
  if (!doc) return 0;
  const pages = doc.pages.filter((p) => !pageIds || pageIds.includes(p.id));
  const author = authorName();
  const found = new Map<string, LinkElement[]>();
  for (const p of pages) {
    const urls = await unlinkedUrls(p);
    if (urls.length) found.set(p.id, urls.map((u) => createLink(u.rect, author, { kind: 'url', url: u.url })));
  }
  const total = [...found.values()].reduce((n, l) => n + l.length, 0);
  if (!total) {
    toast.info('Aucune adresse à relier', 'Pas d’adresse web ni de courriel sans lien dans le texte.');
    return 0;
  }
  apply(`Rendre ${total} adresse${total > 1 ? 's' : ''} cliquable${total > 1 ? 's' : ''}`, (d) => {
    for (const p of d.pages) {
      const links = found.get(p.id);
      if (links) p.elements.push(...(links as Draft<LinkElement>[]));
    }
  });
  toast.success(`${total} lien${total > 1 ? 's' : ''} ajouté${total > 1 ? 's' : ''}`, 'Cliquables dans le PDF exporté (Ctrl+Z pour annuler).');
  return total;
}
