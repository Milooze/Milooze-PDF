/**
 * Couverture des polices incorporées : un sous-ensemble ne contient que les
 * glyphes du document d'origine. Chaque caractère saisi qui en est absent est
 * composé dans la famille de repli (métriquement la plus proche), sans
 * toucher aux caractères couverts.
 */
import type { TextRun, TextStyle } from '@/state/types';
import { getFamily, hbFontFor, isPdfFamily, nearestWeight } from './fonts';
import { normalizeRuns, resolveRunStyle, styledSegments, type RunAttrs } from './richText';

/** Le caractère a-t-il un glyphe dans la police (chargée) du style ? Inconnu (true) si la police n'est pas chargée. */
export function hasGlyph(style: Pick<TextStyle, 'fontFamily' | 'fontWeight' | 'italic'>, cp: number): boolean {
  const hb = hbFontFor(style);
  if (!hb) return true;
  const g = hb.font.glyph(cp);
  return g !== undefined && g !== 0;
}

/**
 * Reporte sur la famille de repli les caractères qu'une police incorporée ne
 * couvre pas. Renvoie les segments (normalisés) ou `undefined` si tout est au
 * style de base.
 */
export function coverRuns(text: string, base: TextStyle, runs: TextRun[] | undefined | null): TextRun[] | undefined {
  const segs = styledSegments(text, base, runs);
  if (!segs.some((s) => isPdfFamily(s.style.fontFamily))) return normalizeRuns(runs);
  const out: TextRun[] = [];
  let changed = false;
  for (const seg of segs) {
    if (!isPdfFamily(seg.style.fontFamily)) {
      out.push({ length: seg.text.length, ...seg.attrs });
      continue;
    }
    const fam = getFamily(seg.style.fontFamily);
    const fallback = fam.embedded?.fallback ?? 'inter';
    const fallbackAttrs: RunAttrs = {
      ...seg.attrs,
      fontFamily: fallback,
      fontWeight: nearestWeight(fallback, seg.style.fontWeight),
      // L'approche d'origine est propre à la police incorporée.
      letterSpacing: seg.attrs.letterSpacing !== undefined ? 0 : undefined,
    };
    if (fallbackAttrs.letterSpacing === undefined) delete fallbackAttrs.letterSpacing;
    let i = 0;
    while (i < seg.text.length) {
      const cp = seg.text.codePointAt(i)!;
      const len = cp > 0xffff ? 2 : 1;
      const control = cp < 32;
      const covered = control || hasGlyph(seg.style, cp);
      const attrs = covered ? seg.attrs : fallbackAttrs;
      if (!covered) changed = true;
      const last = out[out.length - 1];
      if (last && sameAttrs(last, attrs)) last.length += len;
      else out.push({ length: len, ...attrs });
      i += len;
    }
  }
  if (!changed) return normalizeRuns(runs);
  return normalizeRuns(out);
}

function sameAttrs(a: TextRun, b: RunAttrs): boolean {
  const keys = ['color', 'fontWeight', 'italic', 'fontFamily', 'fontScale', 'letterSpacing', 'rise'] as const;
  return keys.every((k) => (a[k] ?? undefined) === (b[k] ?? undefined));
}

/** Style effectif d'un caractère (après repli) : utile aux mesures caractère par caractère. */
export function effectiveStyle(base: TextStyle, attrs: RunAttrs): TextStyle {
  return resolveRunStyle(base, attrs);
}
