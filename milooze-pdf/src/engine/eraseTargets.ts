/**
 * Zones d'effacement natif d'une page : blocs de texte remplacés (glyphes
 * d'origine à retirer) et, en caviardage sécurisé, zones masquées.
 */
import type { PageModel, SourcePageInfo, TextElement } from '@/state/types';
import type { EraseReport, EraseTarget } from './content/eraser';
import { displayRectToUser } from './content/pageContent';
import type { PageText } from './text';

export function isNativeEdit(el: TextElement): boolean {
  return !!el.origin && !!el.mask?.enabled && (el.erase ?? 'native') === 'native';
}

/** Cibles « texte » : fragments d'origine des blocs remplacés. */
export function textEraseTargets(page: PageModel, text: PageText | null, info: SourcePageInfo): EraseTarget[] {
  if (!text) return [];
  const byIndex = new Map(text.fragments.map((f) => [f.index, f]));
  const out: EraseTarget[] = [];
  for (const el of page.elements) {
    if (el.type !== 'text' || !isNativeEdit(el)) continue;
    const rects = el.origin!.itemIndices
      .map((i) => byIndex.get(i))
      .filter((f): f is NonNullable<typeof f> => !!f)
      .map((f) => displayRectToUser({ x: f.x, y: f.top, w: f.w, h: f.h }, info.rotate, info.view));
    if (rects.length) out.push({ id: el.id, rects, kind: 'text' });
  }
  return out;
}

/** Cibles « caviardage » : aplats opaques et masques de repli. */
export function redactTargets(page: PageModel, info: SourcePageInfo): EraseTarget[] {
  const out: EraseTarget[] = [];
  for (const el of page.elements) {
    if (el.type === 'shape' && el.fillOpacity >= 0.9) out.push({ id: el.id, rects: [displayRectToUser(el.rect, info.rotate, info.view)], kind: 'redact' });
    if (el.type === 'text' && el.mask?.enabled && !isNativeEdit(el)) {
      out.push({ id: el.id, rects: [displayRectToUser(el.mask.rect, info.rotate, info.view)], kind: 'redact' });
    }
  }
  return out;
}

/** Nombre de caractères visibles attendus pour un bloc remplacé. */
export function expectedGlyphs(el: TextElement): number {
  return (el.origin?.originalText ?? '').replace(/\s/g, '').length;
}

/**
 * L'effacement natif d'un bloc est validé si l'essentiel de ses glyphes a été
 * retiré et qu'aucun texte voisin n'a résisté à l'analyse.
 */
export function nativeEraseSucceeded(el: TextElement, report: EraseReport): boolean {
  if (report.unsupported.has(el.id)) return false;
  const erased = report.erased.get(el.id) ?? 0;
  const expected = expectedGlyphs(el);
  if (expected === 0) return erased > 0;
  // Les ligatures (« fi » en un glyphe) expliquent un léger déficit.
  return erased >= Math.max(1, Math.floor(expected * 0.6));
}

/** Le caviardage d'une zone a-t-il besoin d'une recomposition en image ? */
export function redactionNeedsRaster(targets: EraseTarget[], report: EraseReport): boolean {
  return targets.some((t) => t.kind === 'redact' && (report.imageHits.has(t.id) || report.vectorHits.has(t.id) || report.unsupported.has(t.id)));
}
