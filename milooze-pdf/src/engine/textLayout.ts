/**
 * Composition de texte partagée par l'aperçu et l'export : césure en lignes,
 * alignement et position des lignes de base. L'aperçu affiche exactement les
 * lignes calculées ici et l'export les dessine aux mêmes coordonnées.
 */
import type { TextRun, TextStyle } from '@/state/types';
import { cssFontStack, hbFontFor, isFontLoaded } from './fonts';
import { normalizeRuns, styledSegments } from './richText';
import { shapeText, shapedWidth } from './typo/harfbuzz';

export interface Measurer {
  /** Largeur en points du texte au corps `style.fontSize`, sans approche. */
  width(text: string, style: TextStyle): number;
  /** Jambage supérieur / inférieur (positifs) en points au corps `style.fontSize`. */
  metrics(style: TextStyle): { ascent: number; descent: number };
}

/** Morceau d'une ligne dans un style donné (texte riche). */
export interface LaidOutSpan {
  text: string;
  style: TextStyle;
  /** Décalage depuis le début de la ligne. */
  x: number;
  width: number;
  /** Décalage de la ligne de base du morceau (pt, exposant > 0) par rapport à celle de la ligne. */
  rise?: number;
}

export interface LaidOutLine {
  text: string;
  width: number;
  /** Décalage horizontal dans la boîte (alignement). */
  x: number;
  /** Haut de la ligne (boîte de ligne CSS) dans la boîte. */
  top: number;
  /** Ligne de base dans la boîte. */
  baseline: number;
  /** Hauteur de la boîte de ligne. */
  height: number;
  /** Morceaux stylés (texte riche) ; absent : style de base uniforme. */
  spans?: LaidOutSpan[];
}

export interface TextLayout {
  lines: LaidOutLine[];
  lineHeight: number;
  height: number;
  /** Plus grande largeur de ligne. */
  contentWidth: number;
  baselineOffset: number;
  ascent: number;
  descent: number;
}

const MEASURE_SIZE = 64;

export function fontCss(style: Pick<TextStyle, 'fontFamily' | 'fontWeight' | 'italic'>, sizePx: number): string {
  return `${style.italic ? 'italic ' : ''}${style.fontWeight} ${sizePx}px ${cssFontStack(style.fontFamily)}`;
}

function charCount(text: string): number {
  let n = 0;
  for (const _ of text) n++;
  return n;
}

let sharedCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
/** Contexte 2D de mesure ; null hors navigateur (tests Node, worker sans canvas). */
function ctx() {
  if (sharedCtx) return sharedCtx;
  try {
    if (typeof OffscreenCanvas !== 'undefined') {
      sharedCtx = new OffscreenCanvas(8, 8).getContext('2d');
    } else if (typeof document !== 'undefined') {
      sharedCtx = document.createElement('canvas').getContext('2d');
    }
  } catch {
    sharedCtx = null;
  }
  return sharedCtx;
}

/** Avance moyenne approchée (em) quand ni HarfBuzz ni canvas ne sont disponibles. */
function approxWidth(text: string, style: Pick<TextStyle, 'fontWeight'>): number {
  return charCount(text) * (style.fontWeight >= 600 ? 0.56 : 0.5);
}

const widthCache = new Map<string, number>();
const metricsCache = new Map<string, { ascent: number; descent: number }>();

/**
 * Mesureur par défaut : HarfBuzz quand la police est chargée (mêmes avances
 * que l'export, ligatures et crénage compris), sinon le moteur du navigateur.
 */
export const canvasMeasurer: Measurer = {
  width(text, style) {
    const hb = hbFontFor(style);
    if (hb) {
      const key = `hb\u0000${hb.key}\u0000${style.letterSpacing === 0 ? 1 : 0}\u0000${text}`;
      let w = widthCache.get(key);
      if (w === undefined) {
        w = shapedWidth(shapeText(hb, text, style.letterSpacing === 0)) / hb.upem;
        if (widthCache.size > 40000) widthCache.clear();
        widthCache.set(key, w);
      }
      return w * style.fontSize;
    }
    const font = fontCss(style, MEASURE_SIZE);
    const key = `${font}\u0000${text}`;
    let w = widthCache.get(key);
    if (w === undefined) {
      const c = ctx();
      if (!c) return approxWidth(text, style) * style.fontSize;
      c.font = font;
      w = c.measureText(text).width / MEASURE_SIZE;
      if (isFontLoaded(style.fontFamily, style.fontWeight, style.italic)) {
        if (widthCache.size > 40000) widthCache.clear();
        widthCache.set(key, w);
      }
    }
    return w * style.fontSize;
  },
  metrics(style) {
    const font = fontCss(style, MEASURE_SIZE);
    let m = metricsCache.get(font);
    if (!m) {
      const hb = hbFontFor(style);
      let measured: { ascent: number; descent: number } | null = null;
      try {
        const c = ctx();
        const tm = c ? ((c.font = font), c.measureText('Hg')) : null;
        if (tm && tm.fontBoundingBoxAscent !== undefined) {
          measured = { ascent: tm.fontBoundingBoxAscent / MEASURE_SIZE, descent: tm.fontBoundingBoxDescent / MEASURE_SIZE };
        }
      } catch {
        /* pas de canvas (tests Node) */
      }
      m = measured ?? (hb ? { ascent: hb.ascender / hb.upem, descent: -hb.descender / hb.upem } : { ascent: 0.8, descent: 0.2 });
      if (isFontLoaded(style.fontFamily, style.fontWeight, style.italic) || (!measured && hb)) metricsCache.set(font, m);
    }
    return { ascent: m.ascent * style.fontSize, descent: m.descent * style.fontSize };
  },
};

export function measureLine(text: string, style: TextStyle, measurer: Measurer = canvasMeasurer): number {
  if (!text) return 0;
  return measurer.width(text, style) + style.letterSpacing * charCount(text);
}

function breakLongWord(word: string, style: TextStyle, maxWidth: number, measurer: Measurer): string[] {
  const parts: string[] = [];
  let current = '';
  for (const ch of word) {
    if (current && measureLine(current + ch, style, measurer) > maxWidth) {
      parts.push(current);
      current = ch;
    } else {
      current += ch;
    }
  }
  if (current) parts.push(current);
  return parts;
}

/** Césure gloutonne d'un paragraphe (sans saut de ligne) à `maxWidth`. */
export function wrapParagraph(paragraph: string, style: TextStyle, maxWidth: number, measurer: Measurer = canvasMeasurer): string[] {
  if (!paragraph.trim()) return [''];
  const tokens = paragraph.split(/(\s+)/).filter((t) => t.length > 0);
  const lines: string[] = [];
  let current = '';
  for (const token of tokens) {
    const isSpace = /^\s+$/.test(token);
    if (isSpace) {
      if (current) current += token;
      continue;
    }
    const candidate = current + token;
    if (!current || measureLine(candidate.trimEnd(), style, measurer) <= maxWidth + 0.01) {
      if (!current && measureLine(token, style, measurer) > maxWidth + 0.01) {
        const pieces = breakLongWord(token, style, maxWidth, measurer);
        lines.push(...pieces.slice(0, -1));
        current = pieces[pieces.length - 1] ?? '';
      } else {
        current = candidate;
      }
    } else {
      lines.push(current.trimEnd());
      if (measureLine(token, style, measurer) > maxWidth + 0.01) {
        const pieces = breakLongWord(token, style, maxWidth, measurer);
        lines.push(...pieces.slice(0, -1));
        current = pieces[pieces.length - 1] ?? '';
      } else {
        current = token;
      }
    }
  }
  if (current || !lines.length) lines.push(current.trimEnd());
  return lines;
}

export function layoutText(
  text: string,
  style: TextStyle,
  boxWidth: number,
  measurer: Measurer = canvasMeasurer,
  runs?: TextRun[] | null,
): TextLayout {
  const norm = normalizeRuns(runs);
  if (norm) return layoutRich(text, style, boxWidth, measurer, norm);
  const lineHeight = style.fontSize * style.lineHeight;
  const { ascent, descent } = measurer.metrics(style);
  // Même règle que les boîtes de ligne CSS : demi-interlignage + jambage supérieur.
  const baselineOffset = (lineHeight - (ascent + descent)) / 2 + ascent;
  const maxWidth = Math.max(1, boxWidth);
  const rawLines = text.split('\n').flatMap((p) => wrapParagraph(p, style, maxWidth, measurer));
  let contentWidth = 0;
  const lines = rawLines.map((t, i) => {
    const width = measureLine(t, style, measurer);
    contentWidth = Math.max(contentWidth, width);
    const x = style.align === 'center' ? (boxWidth - width) / 2 : style.align === 'right' ? boxWidth - width : 0;
    const top = i * lineHeight;
    return { text: t, width, x, top, baseline: top + baselineOffset, height: lineHeight };
  });
  return {
    lines,
    lineHeight,
    height: lines.length * lineHeight,
    contentWidth,
    baselineOffset,
    ascent,
    descent,
  };
}

/**
 * Composition d'un texte riche : césure sur les largeurs réelles de chaque
 * style, puis boîtes de ligne calculées comme en CSS (chaque morceau apporte
 * son demi-interlignage ; la ligne prend le plus grand au-dessus et au-dessous
 * de la ligne de base). Les sauts de ligne du texte sont des sauts forcés.
 */
function layoutRich(text: string, base: TextStyle, boxWidth: number, measurer: Measurer, runs: TextRun[]): TextLayout {
  const segs = styledSegments(text, base, runs);
  const maxWidth = Math.max(1, boxWidth);
  const segAt = (i: number) => {
    for (const s of segs) if (i >= s.start && i < s.end) return s;
    return segs[segs.length - 1];
  };
  /** Largeur de text[a, b) en suivant les styles. */
  const measureRange = (a: number, b: number) => {
    let w = 0;
    for (const s of segs) {
      const lo = Math.max(a, s.start);
      const hi = Math.min(b, s.end);
      if (hi > lo) w += measureLine(text.slice(lo, hi), s.style, measurer);
    }
    return w;
  };

  // Césure en plages [début, fin) de caractères.
  const ranges: [number, number][] = [];
  let p0 = 0;
  for (const paragraph of text.split('\n')) {
    const p1 = p0 + paragraph.length;
    let ls = -1;
    let le = -1;
    const pushLongWord = (a: number, b: number) => {
      // Mot plus large que la boîte : coupé entre deux caractères.
      let start = a;
      for (let i = a + 1; i <= b; i++) {
        if (i - start > 1 && measureRange(start, i) > maxWidth + 0.01) {
          ranges.push([start, i - 1]);
          start = i - 1;
        }
      }
      ls = start;
      le = b;
    };
    const re = /\S+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(paragraph))) {
      const a = p0 + m.index;
      const b = a + m[0].length;
      if (ls < 0) {
        if (measureRange(a, b) > maxWidth + 0.01) pushLongWord(a, b);
        else {
          ls = a;
          le = b;
        }
      } else if (measureRange(ls, b) <= maxWidth + 0.01) {
        le = b;
      } else {
        ranges.push([ls, le]);
        ls = -1;
        if (measureRange(a, b) > maxWidth + 0.01) pushLongWord(a, b);
        else {
          ls = a;
          le = b;
        }
      }
    }
    ranges.push(ls < 0 ? [p0, p0] : [ls, le]);
    p0 = p1 + 1;
  }

  const metricsCache = new Map<TextStyle, { ascent: number; descent: number }>();
  const metricsOf = (st: TextStyle) => {
    let m = metricsCache.get(st);
    if (!m) {
      m = measurer.metrics(st);
      metricsCache.set(st, m);
    }
    return m;
  };
  const extents = (st: TextStyle) => {
    const { ascent, descent } = metricsOf(st);
    const lh = st.fontSize * base.lineHeight;
    const half = (lh - (ascent + descent)) / 2;
    return { up: half + ascent, down: half + descent };
  };

  let top = 0;
  let contentWidth = 0;
  const lines: LaidOutLine[] = ranges.map(([a, b]) => {
    const spans: LaidOutSpan[] = [];
    let x = 0;
    for (const s of segs) {
      const lo = Math.max(a, s.start);
      const hi = Math.min(b, s.end);
      if (hi <= lo) continue;
      const t = text.slice(lo, hi);
      const w = measureLine(t, s.style, measurer);
      const rise = s.attrs.rise ? s.attrs.rise * base.fontSize : 0;
      spans.push({ text: t, style: s.style, x, width: w, ...(rise ? { rise } : {}) });
      x += w;
    }
    const parts = spans.length ? spans.map((sp) => ({ style: sp.style, rise: sp.rise ?? 0 })) : [{ style: segAt(Math.max(0, a - 1)).style, rise: 0 }];
    let up = 0;
    let down = 0;
    for (const p of parts) {
      // Un exposant monte sa boîte, un indice la descend : la ligne les englobe.
      const e = extents(p.style);
      up = Math.max(up, e.up + p.rise);
      down = Math.max(down, e.down - p.rise);
    }
    const height = up + down;
    const width = x;
    contentWidth = Math.max(contentWidth, width);
    const lx = base.align === 'center' ? (boxWidth - width) / 2 : base.align === 'right' ? boxWidth - width : 0;
    const line: LaidOutLine = { text: text.slice(a, b), width, x: lx, top, baseline: top + up, height, spans };
    top += height;
    return line;
  });
  const { ascent, descent } = metricsOf(base);
  return {
    lines,
    lineHeight: base.fontSize * base.lineHeight,
    height: top,
    contentWidth,
    baselineOffset: lines[0] ? lines[0].baseline - lines[0].top : 0,
    ascent,
    descent,
  };
}

/** Plus grand corps (pas de 0,1 pt) pour lequel le texte tient dans la boîte. */
export function fitFontSize(
  text: string,
  style: TextStyle,
  box: { w: number; h: number },
  measurer: Measurer = canvasMeasurer,
  minSize = 4,
  runs?: TextRun[] | null,
): number {
  // Les corps des segments sont relatifs au corps de base : ils suivent.
  const fits = (size: number) => {
    const l = layoutText(text, { ...style, fontSize: size }, box.w, measurer, runs);
    return l.height <= box.h + 0.01 && l.contentWidth <= box.w + 0.5;
  };
  if (fits(style.fontSize)) return style.fontSize;
  let lo = minSize;
  let hi = style.fontSize;
  if (!fits(lo)) return lo;
  for (let i = 0; i < 24 && hi - lo > 0.05; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  return Math.floor(lo * 10) / 10;
}

export interface OverflowReport {
  overflows: boolean;
  excessHeight: number;
  lineCount: number;
}

export function overflowOf(
  text: string,
  style: TextStyle,
  box: { w: number; h: number },
  measurer: Measurer = canvasMeasurer,
): OverflowReport {
  const l = layoutText(text, style, box.w, measurer);
  const excessHeight = Math.max(0, l.height - box.h);
  return { overflows: excessHeight > 0.5 || l.contentWidth > box.w + 0.5, excessHeight, lineCount: l.lines.length };
}
