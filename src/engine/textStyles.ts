/**
 * Styles réels du texte d'une page PDF, pour une édition strictement fidèle :
 * - couleur exacte de chaque caractère, lue dans le flux de contenu
 *   (opérateurs g / rg / k / cs + sc / scn, XObjects Form compris) ;
 * - assemblage d'un bloc en texte riche : une ligne du PDF = une ligne du
 *   texte (sauts de ligne conservés), un segment par changement de couleur,
 *   de graisse, d'italique, de famille, de corps ou d'approche.
 */
import { eraseInContent, type TextProbe } from './content/eraser';
import { readPageContent } from './content/pageContent';
import { displayDownToUser } from './geometry';
import { normalizeRuns } from './richText';
import { loadSourceDoc } from './sourceDoc';
import type { FontFamilyId, FontWeight, Rotation, TextRun } from '@/state/types';

/* ------------------------------------------------------------------ */
/* Couleurs lues dans le flux                                          */
/* ------------------------------------------------------------------ */

const probeCache = new Map<string, Promise<TextProbe[]>>();

/** Opérations d'affichage de texte d'une page source (position, corps, couleur). */
export function pageTextProbes(sourceId: string, index: number): Promise<TextProbe[]> {
  const key = `${sourceId}:${index}`;
  let p = probeCache.get(key);
  if (!p) {
    p = (async () => {
      const doc = await loadSourceDoc(sourceId);
      const page = doc.getPage(index);
      const probes: TextProbe[] = [];
      eraseInContent(readPageContent(page), {
        ctx: doc.context,
        resources: page.node.Resources(),
        targets: [],
        registerForm: () => '',
        onText: (r) => probes.push(r),
      });
      return probes;
    })();
    p.catch(() => probeCache.delete(key));
    probeCache.set(key, p);
    if (probeCache.size > 64) probeCache.delete(probeCache.keys().next().value!);
  }
  return p;
}

export interface FragmentGeometry {
  str: string;
  /** Espace affiché (y vers le bas) : gauche, ligne de base, largeur, corps. */
  x: number;
  baseline: number;
  w: number;
  size: number;
}

/** Couleur et police d'une plage de caractères [start, end) d'un fragment. */
export interface ColorRange {
  start: number;
  end: number;
  /** #RRGGBB, ou null si l'espace colorimétrique est inconnu (couleur alors relevée sur le rendu). */
  color: string | null;
  /** Nom de la police dans le PDF (BaseFont), '' si inconnu. */
  font: string;
  /** Référence de l'objet police (« 12 0 R »), '' si inconnue. */
  fontRef: string;
  /** Approche Tc apparente (pt). */
  tc: number;
  /** Espacement des mots Tw apparent (pt). */
  tw: number;
}

/**
 * Couleur et police de chaque caractère d'un fragment pdf.js d'après les
 * opérations du flux qui le recouvrent (même ligne de base, étendue
 * commune) ; vide si aucune n'est trouvée.
 */
export function colorsForFragment(
  frag: FragmentGeometry,
  probes: TextProbe[],
  page: { rotate: Rotation; view: [number, number, number, number] },
): ColorRange[] {
  const n = frag.str.length;
  if (!n) return [];
  const a = displayDownToUser({ x: frag.x, y: frag.baseline }, page.rotate, page.view);
  const b = displayDownToUser({ x: frag.x + Math.max(frag.w, 0.01), y: frag.baseline }, page.rotate, page.view);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy || 1;
  const len = Math.sqrt(len2);
  /** Position le long du fragment (0 = début, 1 = fin) et écart à sa ligne de base. */
  const project = (x: number, y: number) => ({ t: ((x - a.x) * dx + (y - a.y) * dy) / len2, off: Math.abs((x - a.x) * dy - (y - a.y) * dx) / len });
  const hits: { t0: number; t1: number; color: string | null; font: string; fontRef: string; tc: number; tw: number }[] = [];
  for (const p of probes) {
    if (p.mode === 3 || p.mode === 7) continue;
    const s = project(p.x0, p.y0);
    if (s.off > Math.max(frag.size, p.size) * 0.35) continue;
    const t1 = Number.isFinite(p.x1) ? project(p.x1, p.y1).t : s.t + 1e6;
    const lo = Math.min(s.t, t1);
    const hi = Math.max(s.t, t1);
    // Recouvrement avec le fragment (tolérance d'un demi-caractère).
    const pad = 0.5 / n;
    if (hi < -pad || lo > 1 + pad) continue;
    hits.push({ t0: lo, t1: hi, color: p.color, font: p.font ?? '', fontRef: p.fontRef ?? '', tc: p.tc ?? 0, tw: p.tw ?? 0 });
  }
  if (!hits.length) return [];
  hits.sort((p, q) => p.t0 - q.t0);
  // Chaque caractère : l'opération qui couvre son centre, sinon la plus proche.
  const picks: (typeof hits)[number][] = [];
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    let best = hits[0];
    let bestDist = Infinity;
    for (const h of hits) {
      const d = t < h.t0 ? h.t0 - t : t > h.t1 ? t - h.t1 : 0;
      if (d < bestDist || (d === 0 && h.t0 >= best.t0)) {
        best = h;
        bestDist = d;
      }
    }
    picks.push(best);
  }
  const ranges: ColorRange[] = [];
  for (let i = 0; i < n; i++) {
    const last = ranges[ranges.length - 1];
    const { color, font, fontRef, tc, tw } = picks[i];
    if (last && last.color === color && last.font === font && last.fontRef === fontRef && last.tc === tc && last.tw === tw) last.end = i + 1;
    else ranges.push({ start: i, end: i + 1, color, font, fontRef, tc, tw });
  }
  return ranges;
}

/* ------------------------------------------------------------------ */
/* Assemblage d'un bloc en texte riche                                 */
/* ------------------------------------------------------------------ */

/** Style complet d'un caractère du bloc. */
export interface CharStyle {
  color: string;
  fontWeight: FontWeight;
  italic: boolean;
  fontFamily: FontFamilyId;
  /** Corps (pt). */
  size: number;
  /** Approche (pt) qui redonne au fragment sa largeur exacte dans le PDF. */
  letterSpacing?: number;
  /** Décalage de la ligne de base par rapport à celle de la ligne (pt, exposant > 0). */
  rise?: number;
}

export interface StyledFragment {
  str: string;
  x: number;
  w: number;
  size: number;
  /** Style par plage de caractères du fragment (au moins une). */
  styles: { start: number; end: number; style: CharStyle }[];
  /**
   * Approche (pt) de l'espace insérée avant ce fragment pour que le blanc
   * entre les deux fragments garde exactement sa largeur d'origine
   * (justification, tabulations courtes).
   */
  spaceBefore?: number;
}

export interface RichBlock {
  /** Texte : une ligne du PDF par ligne, espaces normalisés. */
  text: string;
  /** Style majoritaire (base de l'élément). */
  base: CharStyle;
  runs: TextRun[] | undefined;
  /** Plus grand corps de chaque ligne (interlignage). */
  lineSizes: number[];
}

const sameStyle = (a: CharStyle, b: CharStyle) =>
  a.color === b.color &&
  a.fontWeight === b.fontWeight &&
  a.italic === b.italic &&
  a.fontFamily === b.fontFamily &&
  Math.abs(a.size - b.size) < 0.05 &&
  Math.abs((a.letterSpacing ?? 0) - (b.letterSpacing ?? 0)) < 0.0005 &&
  Math.abs((a.rise ?? 0) - (b.rise ?? 0)) < 0.05;

/**
 * Approche (pt par caractère) qui redonne à un fragment sa largeur réelle :
 * corrige les écarts de chasse entre la police d'origine et sa remplaçante
 * (« · » plus large dans Arimo que dans Helvetica…) et les espacements Tc/Tw
 * du PDF. Nulle si l'écart est négligeable ou trop grand pour être une
 * question d'approche (tabulation, mauvais appariement).
 */
export function spacingCorrection(actualWidth: number, measuredWidth: number, chars: number, size: number): number {
  if (chars < 2 || !(actualWidth > 0) || !(measuredWidth > 0)) return 0;
  const diff = actualWidth - measuredWidth;
  if (Math.abs(diff) < Math.max(0.08, actualWidth * 0.002)) return 0;
  const ls = diff / chars;
  if (Math.abs(ls) > size * 0.15) return 0;
  return Math.round(ls * 1000) / 1000;
}

/**
 * Assemble les lignes d'un bloc (fragments triés de gauche à droite) en un
 * texte riche. Une espace est insérée entre deux fragments séparés d'un blanc
 * (comme l'extraction de texte) ; les blancs consécutifs sont réduits à un.
 */
export function assembleRichBlock(lines: StyledFragment[][]): RichBlock {
  const chars: { ch: string; style: CharStyle }[] = [];
  const lineSizes: number[] = [];
  lines.forEach((frags, li) => {
    if (li > 0) chars.push({ ch: '\n', style: chars[chars.length - 1]?.style ?? frags[0]?.styles[0].style });
    const lineStart = chars.length;
    let prev: StyledFragment | null = null;
    let maxSize = 0;
    for (const f of frags) {
      if (prev) {
        const gap = f.x - (prev.x + prev.w);
        const last = chars[chars.length - 1];
        if (gap > Math.min(prev.size, f.size) * 0.18 && last && !/\s/.test(last.ch) && !/^\s/.test(f.str)) {
          // L'espace garde la largeur réelle du blanc (approche propre à ce seul caractère).
          const style = f.spaceBefore !== undefined ? { ...last.style, letterSpacing: f.spaceBefore } : last.style;
          chars.push({ ch: ' ', style });
        }
      }
      for (const r of f.styles) {
        maxSize = Math.max(maxSize, r.style.size);
        for (let i = r.start; i < r.end; i++) {
          const ch = f.str[i];
          if (ch === undefined) continue;
          const c = /\s/.test(ch) ? ' ' : ch;
          // Blancs consécutifs et blancs de début de ligne réduits.
          if (c === ' ' && (chars.length === lineStart || chars[chars.length - 1].ch === ' ')) continue;
          chars.push({ ch: c, style: r.style });
        }
      }
      prev = f;
    }
    // Blancs de fin de ligne retirés.
    while (chars.length > lineStart && chars[chars.length - 1].ch === ' ') chars.pop();
    lineSizes.push(maxSize || frags[0]?.size || 0);
  });

  // Style de base : le plus fréquent (hors blancs).
  const counts: { style: CharStyle; n: number }[] = [];
  for (const c of chars) {
    if (/\s/.test(c.ch)) continue;
    const hit = counts.find((k) => sameStyle(k.style, c.style));
    if (hit) hit.n++;
    else counts.push({ style: c.style, n: 1 });
  }
  counts.sort((p, q) => q.n - p.n);
  const base = counts[0]?.style ?? chars[0]?.style ?? { color: '#000000', fontWeight: 400, italic: false, fontFamily: 'inter', size: 12, letterSpacing: 0 };
  // Le style de base n'est jamais décalé : les exposants le sont par rapport à lui.
  if (base.rise) base.rise = 0;

  // Les blancs prennent le style du caractère précédent (sauf approche
  // propre à l'espace) : pas de segment inutile.
  const runs: TextRun[] = [];
  for (let i = 0; i < chars.length; i++) {
    const own = chars[i].style;
    const prev = i > 0 ? chars[i - 1].style : own;
    const st = /\s/.test(chars[i].ch) && i > 0 ? (sameStyle(own, prev) || Math.abs((own.letterSpacing ?? 0) - (prev.letterSpacing ?? 0)) < 0.0005 ? prev : { ...prev, letterSpacing: own.letterSpacing }) : own;
    chars[i] = { ch: chars[i].ch, style: st };
    const attrs: TextRun = { length: 1 };
    if (st.color !== base.color) attrs.color = st.color;
    if (st.fontWeight !== base.fontWeight) attrs.fontWeight = st.fontWeight;
    if (st.italic !== base.italic) attrs.italic = st.italic;
    if (st.fontFamily !== base.fontFamily) attrs.fontFamily = st.fontFamily;
    const scale = Math.round((st.size / base.size) * 1000) / 1000;
    if (Math.abs(scale - 1) >= 0.02) attrs.fontScale = scale;
    if (Math.abs((st.letterSpacing ?? 0) - (base.letterSpacing ?? 0)) >= 0.0005) attrs.letterSpacing = st.letterSpacing ?? 0;
    const rise = Math.round(((st.rise ?? 0) / base.size) * 1000) / 1000;
    if (Math.abs(rise) >= 0.02) attrs.rise = rise;
    runs.push(attrs);
  }
  return { text: chars.map((c) => c.ch).join(''), base, runs: normalizeRuns(runs), lineSizes };
}

/**
 * Interlignage (multiple du corps) qui reproduit les lignes de base du PDF
 * avec des boîtes de ligne CSS : moindres carrés sur
 * écart_i = f·(s_i + s_{i+1})/2 + (a − d)·(s_{i+1} − s_i)/2,
 * s = plus grand corps de la ligne, a / d = jambages relatifs de la police.
 */
export function fitLineHeight(baselines: number[], lineSizes: number[], ascent: number, descent: number): number {
  if (baselines.length < 2) return 1.2;
  let num = 0;
  let den = 0;
  for (let i = 0; i + 1 < baselines.length; i++) {
    const gap = baselines[i + 1] - baselines[i];
    const w = (lineSizes[i] + lineSizes[i + 1]) / 2;
    const c = ((ascent - descent) * (lineSizes[i + 1] - lineSizes[i])) / 2;
    num += w * (gap - c);
    den += w * w;
  }
  const f = den > 0 ? num / den : 1.2;
  return Math.round(Math.min(3, Math.max(0.8, f)) * 1000) / 1000;
}
