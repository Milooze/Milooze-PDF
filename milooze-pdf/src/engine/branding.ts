/**
 * Mise en page de l'image de marque (en-tête, pied de page, numérotation,
 * filigrane) et des tampons, en espace « final » (page telle qu'affichée).
 * Le même résultat est rendu par l'aperçu et dessiné par l'export.
 */
import { formatDate } from '@/lib/format';
import type { Branding, StampElement, TextStyle } from '@/state/types';
import { canvasMeasurer, measureLine, type Measurer } from './textLayout';

export interface TokenContext {
  page: number;
  total: number;
  title: string;
  author: string;
  date: string;
  fileName: string;
}

export const TOKENS: { token: string; label: string }[] = [
  { token: '{page}', label: 'Numéro de page' },
  { token: '{total}', label: 'Nombre de pages' },
  { token: '{title}', label: 'Titre du document' },
  { token: '{author}', label: 'Auteur' },
  { token: '{date}', label: 'Date du jour' },
  { token: '{file}', label: 'Nom du fichier' },
];

export function resolveTokens(template: string, ctx: TokenContext): string {
  return template
    .replace(/\{page\}/gi, String(ctx.page))
    .replace(/\{total\}/gi, String(ctx.total))
    .replace(/\{title\}/gi, ctx.title)
    .replace(/\{author\}/gi, ctx.author)
    .replace(/\{date\}/gi, ctx.date)
    .replace(/\{file\}/gi, ctx.fileName)
    .trim();
}

export function tokenContext(
  pageIndex: number,
  total: number,
  doc: { title: string; metadata: { author: string } },
  fileName: string,
  now: number = Date.now(),
): TokenContext {
  return {
    page: pageIndex + 1,
    total,
    title: doc.title,
    author: doc.metadata.author || '',
    date: formatDate(now),
    fileName,
  };
}

export interface PlacedText {
  text: string;
  /** Origine gauche de la ligne de base, en espace final (y vers le bas). */
  x: number;
  baseline: number;
  width: number;
  style: TextStyle;
  opacity: number;
  /** Rotation en degrés (sens horaire, convention CSS) autour du centre du texte. */
  angle: number;
  /** Centre visuel du texte (rotation). */
  cx: number;
  cy: number;
}

export interface PlacedLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  width: number;
}

export interface BrandingLayout {
  texts: PlacedText[];
  lines: PlacedLine[];
}

function bandStyle(b: Branding): TextStyle {
  return {
    fontFamily: b.fontFamily,
    fontWeight: 400,
    italic: false,
    fontSize: b.fontSize,
    lineHeight: 1,
    letterSpacing: 0,
    color: b.color,
    align: 'left',
  };
}

function placed(text: string, x: number, baseline: number, style: TextStyle, measurer: Measurer, opacity = 1, angle = 0): PlacedText {
  const width = measureLine(text, style, measurer);
  const { ascent, descent } = measurer.metrics(style);
  return { text, x, baseline, width, style, opacity, angle, cx: x + width / 2, cy: baseline - (ascent - descent) / 2 };
}

/**
 * @param pageIndex index 0 de la page
 * @param width,height taille finale de la page (rotation et recadrage appliqués)
 */
export function brandingLayout(
  b: Branding,
  ctx: TokenContext,
  width: number,
  height: number,
  opts: { bands: boolean; watermark: boolean },
  measurer: Measurer = canvasMeasurer,
): BrandingLayout {
  const texts: PlacedText[] = [];
  const lines: PlacedLine[] = [];
  const skip = b.skipFirstPage && ctx.page === 1;
  const style = bandStyle(b);
  const m = Math.min(b.margin, width / 4, height / 4);

  const band = (left: string, center: string, right: string, baseline: number) => {
    const l = resolveTokens(left, ctx);
    const c = resolveTokens(center, ctx);
    const r = resolveTokens(right, ctx);
    if (l) texts.push(placed(l, m, baseline, style, measurer));
    if (c) {
      const w = measureLine(c, style, measurer);
      texts.push(placed(c, (width - w) / 2, baseline, style, measurer));
    }
    if (r) {
      const w = measureLine(r, style, measurer);
      texts.push(placed(r, width - m - w, baseline, style, measurer));
    }
    return Boolean(l || c || r);
  };

  if (opts.bands && !skip) {
    const headerBaseline = m + b.fontSize;
    const footerBaseline = height - m;
    if (b.header.enabled && band(b.header.left, b.header.center, b.header.right, headerBaseline) && b.dividers) {
      const y = headerBaseline + b.fontSize * 0.7;
      lines.push({ x1: m, y1: y, x2: width - m, y2: y, color: b.color, width: 0.4 });
    }
    let footerUsed = false;
    if (b.footer.enabled) footerUsed = band(b.footer.left, b.footer.center, b.footer.right, footerBaseline);
    if (b.pageNumbers.enabled) {
      const label = resolveTokens(b.pageNumbers.format, ctx);
      if (label) {
        const w = measureLine(label, style, measurer);
        const pos = b.pageNumbers.position;
        const x = pos === 'bottom-left' ? m : pos === 'bottom-center' ? (width - w) / 2 : width - m - w;
        const baseline = pos === 'top-right' ? headerBaseline : footerBaseline;
        texts.push(placed(label, x, baseline, style, measurer));
        if (pos !== 'top-right') footerUsed = true;
      }
    }
    if (footerUsed && b.footer.enabled && b.dividers) {
      const y = footerBaseline - b.fontSize * 1.45;
      lines.push({ x1: m, y1: y, x2: width - m, y2: y, color: b.color, width: 0.4 });
    }
  }

  if (opts.watermark && b.watermark.enabled && b.watermark.text.trim()) {
    const wm = b.watermark;
    const wstyle: TextStyle = { ...style, fontWeight: 700, fontSize: wm.fontSize, color: wm.color, letterSpacing: wm.fontSize * 0.04 };
    const text = resolveTokens(wm.text, ctx);
    const w = measureLine(text, wstyle, measurer);
    const { ascent, descent } = measurer.metrics(wstyle);
    const centers: [number, number][] = [];
    if (wm.tiled) {
      const stepX = w + wm.fontSize * 1.2;
      const stepY = wm.fontSize * 3.2;
      for (let row = 0, y = stepY / 2; y < height + stepY; y += stepY, row++) {
        for (let x = (row % 2) * (stepX / 2); x < width + stepX; x += stepX) centers.push([x, y]);
      }
    } else {
      centers.push([width / 2, height / 2]);
    }
    for (const [cx, cy] of centers) {
      texts.push({
        text,
        x: cx - w / 2,
        baseline: cy + (ascent - descent) / 2,
        width: w,
        style: wstyle,
        opacity: wm.opacity,
        angle: wm.angle,
        cx,
        cy,
      });
    }
  }
  return { texts, lines };
}

/* ------------------------------------------------------------------ */
/* Tampons                                                             */
/* ------------------------------------------------------------------ */

export interface StampLayout {
  label: PlacedText;
  meta: PlacedText | null;
  radius: number;
  border: number;
}

export function stampMetaText(el: StampElement): string {
  const d = new Date(el.date);
  const date = Number.isNaN(d.getTime())
    ? ''
    : `${d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' })} ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
  return [el.author, date].filter(Boolean).join(' · ');
}

/** Disposition d'un tampon, relative au coin supérieur gauche de sa boîte. */
export function stampLayout(el: StampElement, measurer: Measurer = canvasMeasurer): StampLayout {
  const { w, h } = el.rect;
  const border = Math.max(1.2, Math.min(w, h) * 0.05);
  const padX = Math.max(6, h * 0.22);
  const metaText = el.showMeta ? stampMetaText(el) : '';
  const labelStyle: TextStyle = {
    fontFamily: 'inter',
    fontWeight: 700,
    italic: false,
    fontSize: 10,
    lineHeight: 1,
    letterSpacing: 0,
    color: el.color,
    align: 'left',
  };
  const metaStyle: TextStyle = { ...labelStyle, fontWeight: 500 };
  const maxW = Math.max(4, w - padX * 2);
  let labelSize = metaText ? h * 0.36 : h * 0.5;
  labelStyle.letterSpacing = labelSize * 0.06;
  const lw = measureLine(el.label, { ...labelStyle, fontSize: labelSize, letterSpacing: labelSize * 0.06 }, measurer);
  if (lw > maxW) labelSize *= maxW / lw;
  labelStyle.fontSize = labelSize;
  labelStyle.letterSpacing = labelSize * 0.06;
  const labelW = measureLine(el.label, labelStyle, measurer);
  const lm = measurer.metrics(labelStyle);
  let meta: PlacedText | null = null;
  let labelBaseline: number;
  if (metaText) {
    let metaSize = Math.max(4, labelSize * 0.46);
    metaStyle.fontSize = metaSize;
    const mw = measureLine(metaText, metaStyle, measurer);
    if (mw > maxW) {
      metaSize *= maxW / mw;
      metaStyle.fontSize = metaSize;
    }
    const mm = measurer.metrics(metaStyle);
    const gap = labelSize * 0.22;
    const blockH = lm.ascent + lm.descent * 0.4 + gap + mm.ascent + mm.descent * 0.6;
    const top = (h - blockH) / 2;
    labelBaseline = top + lm.ascent;
    const metaBaseline = labelBaseline + lm.descent * 0.4 + gap + mm.ascent;
    const metaW = measureLine(metaText, metaStyle, measurer);
    meta = placed(metaText, (w - metaW) / 2, metaBaseline, { ...metaStyle }, measurer);
  } else {
    labelBaseline = h / 2 + (lm.ascent - lm.descent) / 2;
  }
  const label = placed(el.label, (w - labelW) / 2, labelBaseline, { ...labelStyle }, measurer);
  return { label, meta, radius: Math.min(8, h * 0.18), border };
}

/** Hauteur de boîte CSS (line-height = corps) pour placer une ligne de base. */
export function cssTopForBaseline(style: TextStyle, baseline: number, measurer: Measurer = canvasMeasurer): number {
  const { ascent, descent } = measurer.metrics(style);
  return baseline - ((style.fontSize - (ascent + descent)) / 2 + ascent);
}
