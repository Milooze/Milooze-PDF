/**
 * Composition de texte partagée par l'aperçu et l'export : césure en lignes,
 * alignement et position des lignes de base. L'aperçu affiche exactement les
 * lignes calculées ici et l'export les dessine aux mêmes coordonnées.
 */
import type { TextStyle } from '@/state/types';
import { cssFontStack, hbFontFor, isFontLoaded } from './fonts';
import { shapeText, shapedWidth } from './typo/harfbuzz';

export interface Measurer {
  /** Largeur en points du texte au corps `style.fontSize`, sans approche. */
  width(text: string, style: TextStyle): number;
  /** Jambage supérieur / inférieur (positifs) en points au corps `style.fontSize`. */
  metrics(style: TextStyle): { ascent: number; descent: number };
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
function ctx() {
  if (sharedCtx) return sharedCtx;
  if (typeof OffscreenCanvas !== 'undefined') {
    sharedCtx = new OffscreenCanvas(8, 8).getContext('2d');
  } else if (typeof document !== 'undefined') {
    sharedCtx = document.createElement('canvas').getContext('2d');
  }
  if (!sharedCtx) throw new Error('Canvas 2D indisponible pour la mesure du texte');
  return sharedCtx;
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
        c.font = font;
        const tm = c.measureText('Hg');
        if (tm.fontBoundingBoxAscent !== undefined) {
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
): TextLayout {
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
    return { text: t, width, x, top, baseline: top + baselineOffset };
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

/** Plus grand corps (pas de 0,1 pt) pour lequel le texte tient dans la boîte. */
export function fitFontSize(
  text: string,
  style: TextStyle,
  box: { w: number; h: number },
  measurer: Measurer = canvasMeasurer,
  minSize = 4,
): number {
  const fits = (size: number) => {
    const l = layoutText(text, { ...style, fontSize: size }, box.w, measurer);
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
