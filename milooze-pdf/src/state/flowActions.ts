/**
 * Écoulement du texte : un bloc modifié qui a grandi pousse vers le bas le
 * texte qui le suit dans sa colonne (paragraphes d'origine convertis en blocs
 * éditables et déplacés, blocs déjà modifiés décalés), en une seule étape
 * annulable. Les filets, images et dessins ne bougent pas.
 */
import type { Draft } from 'immer';
import { extractPageText, type TextBlock } from '@/engine/text';
import { apply, findElement, findPage } from './commands';
import { getDoc } from './documentStore';
import { authorName } from './settingsStore';
import { textElementFromBlock, textOverflow } from './textOps';
import { toast } from './toastStore';
import type { PageModel, TextElement } from './types';

interface Follower {
  top: number;
  bottom: number;
  size: number;
  block?: TextBlock;
  element?: TextElement;
}

const overlapRatio = (a0: number, a1: number, b0: number, b1: number) => {
  const o = Math.min(a1, b1) - Math.max(a0, b0);
  return o / Math.max(1, Math.min(a1 - a0, b1 - b0));
};

/** Bas de la zone réservée d'un bloc (zone d'origine, déplacée par l'écoulement). */
function reservedBottom(el: TextElement): number {
  const base = el.mask ? el.mask.rect.y + el.mask.rect.h : el.rect.y + el.rect.h;
  return base + (el.flow?.dy ?? 0) + (el.flow?.grow ?? 0);
}

/**
 * Texte qui suit `el` dans sa colonne : blocs d'origine non encore modifiés et
 * blocs modifiés, tant qu'ils se suivent (un grand blanc, un pied de page,
 * arrête l'écoulement).
 */
async function followersOf(page: PageModel, el: TextElement): Promise<Follower[]> {
  const x0 = el.rect.x;
  const x1 = el.rect.x + el.rect.w;
  const start = reservedBottom(el);
  const used = new Set(page.elements.flatMap((e) => (e.type === 'text' && e.origin ? e.origin.itemIndices : [])));
  const candidates: Follower[] = [];
  const text = page.source ? await extractPageText(page.source.sourceId, page.source.index).catch(() => null) : null;
  for (const b of text?.blocks ?? []) {
    if (b.fragmentIndices.some((i) => used.has(i))) continue;
    if (b.rect.y < start - 1 || overlapRatio(x0, x1, b.rect.x, b.rect.x + b.rect.w) < 0.3) continue;
    candidates.push({ top: b.rect.y, bottom: b.rect.y + b.rect.h, size: b.size, block: b });
  }
  for (const e of page.elements) {
    if (e.type !== 'text' || e.id === el.id) continue;
    if (e.rect.y < start - 1 || overlapRatio(x0, x1, e.rect.x, e.rect.x + e.rect.w) < 0.3) continue;
    candidates.push({ top: e.rect.y, bottom: e.rect.y + e.rect.h, size: e.style.fontSize, element: e });
  }
  candidates.sort((a, b) => a.top - b.top);
  const out: Follower[] = [];
  let prev = start;
  for (const c of candidates) {
    if (c.top - prev > Math.max(3 * c.size, 28)) break;
    out.push(c);
    prev = Math.max(prev, c.bottom);
  }
  return out;
}

/** Nombre de blocs que « Décaler la suite » déplacerait (0 : rien à pousser). */
export async function followingCount(elementId: string): Promise<number> {
  const doc = getDoc();
  const found = doc && findElement(doc, elementId);
  if (!found || found.element.type !== 'text') return 0;
  return (await followersOf(found.page, found.element)).length;
}

/** Pousse le texte suivant d'autant que le bloc déborde de sa zone d'origine. */
export async function pushFollowingText(elementId: string): Promise<void> {
  const doc = getDoc();
  const found = doc && findElement(doc, elementId);
  if (!found || found.element.type !== 'text') return;
  const { page, element: el } = found;
  const dy = Math.ceil(textOverflow(el).excess * 10) / 10;
  if (dy <= 0.2) return;
  const followers = await followersOf(page, el);
  if (!followers.length) {
    toast.info('Rien à décaler', 'Aucun texte ne suit ce bloc dans sa colonne.');
    return;
  }
  const author = authorName();
  const text = page.source ? await extractPageText(page.source.sourceId, page.source.index).catch(() => null) : null;
  const converted: TextElement[] = [];
  for (const f of followers) if (f.block) converted.push(await textElementFromBlock(page, f.block, author, text));
  const moved = new Set(followers.flatMap((f) => (f.element ? [f.element.id] : [])));
  const lowest = Math.max(...followers.map((f) => f.bottom)) + dy;
  const ok = apply(`Décaler la suite (${followers.length} bloc${followers.length > 1 ? 's' : ''})`, (d) => {
    const p = findPage(d, page.id);
    if (!p) return;
    for (const e of p.elements) {
      if (e.type !== 'text') continue;
      if (e.id === el.id) e.flow = { dy: e.flow?.dy ?? 0, grow: (e.flow?.grow ?? 0) + dy };
      else if (moved.has(e.id)) {
        e.rect.y += dy;
        e.flow = { dy: (e.flow?.dy ?? 0) + dy, grow: e.flow?.grow ?? 0 };
      }
    }
    for (const c of converted) {
      c.rect.y += dy;
      c.flow = { dy, grow: 0 };
      p.elements.push(c as Draft<TextElement>);
    }
  });
  if (ok === false) return;
  const n = followers.length;
  const atBottom = lowest > page.height - 18;
  toast.success(
    `Texte suivant décalé de ${dy.toFixed(1).replace('.', ',')} pt`,
    `${n} bloc${n > 1 ? 's' : ''} déplacé${n > 1 ? 's' : ''} (Ctrl+Z pour annuler). ${atBottom ? 'Attention : le texte atteint le bas de la page.' : 'Les filets et images ne bougent pas.'}`,
  );
}
