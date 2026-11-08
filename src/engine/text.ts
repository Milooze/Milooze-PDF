/**
 * Extraction et structuration du texte d'une page : fragments pdf.js →
 * lignes → blocs (paragraphes). Les blocs sont la granularité d'édition
 * « au clic » de la couche d'édition, les fragments servent au diff et à
 * l'accrochage des surlignages.
 */
import type { Rect } from '@/state/types';
import { getPage, pdfjs } from './pdfjs';
import { unionRects } from './geometry';

export interface TextFragment {
  /** Index du fragment dans `getTextContent().items`. */
  index: number;
  str: string;
  x: number;
  top: number;
  w: number;
  h: number;
  baseline: number;
  size: number;
  fontName: string;
  /** Famille générique annoncée par pdf.js (sans-serif, serif, monospace). */
  genericFamily: string;
}

export interface TextLine {
  fragments: number[];
  text: string;
  rect: Rect;
  baseline: number;
  size: number;
  fontName: string;
}

export interface TextBlock {
  id: string;
  lines: TextLine[];
  /** Texte en un paragraphe (lignes jointes par une espace) : structure, diff. */
  text: string;
  /** Texte ligne à ligne (sauts de ligne du PDF conservés) : édition, IA. */
  rawText: string;
  rect: Rect;
  size: number;
  fontName: string;
  genericFamily: string;
  /** Interlignage estimé (multiple du corps). */
  lineHeight: number;
  align: 'left' | 'center' | 'right';
  fragmentIndices: number[];
  mixedFonts: boolean;
}

export interface PageText {
  fragments: TextFragment[];
  lines: TextLine[];
  blocks: TextBlock[];
  charCount: number;
}

/* ------------------------------------------------------------------ */
/* Regroupement (pur, testable)                                        */
/* ------------------------------------------------------------------ */

function joinFragments(frags: TextFragment[]): string {
  let out = '';
  let prev: TextFragment | null = null;
  for (const f of frags) {
    if (prev) {
      const gap = f.x - (prev.x + prev.w);
      const needsSpace = gap > Math.min(prev.size, f.size) * 0.18 && !/\s$/.test(out) && !/^\s/.test(f.str);
      if (needsSpace) out += ' ';
    }
    out += f.str;
    prev = f;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function dominantFont(frags: TextFragment[]): { fontName: string; mixed: boolean } {
  const counts = new Map<string, number>();
  for (const f of frags) counts.set(f.fontName, (counts.get(f.fontName) ?? 0) + f.str.trim().length);
  let best = frags[0]?.fontName ?? '';
  let max = -1;
  for (const [name, n] of counts) {
    if (n > max) {
      max = n;
      best = name;
    }
  }
  const significant = [...counts.values()].filter((n) => n > 0).length;
  return { fontName: best, mixed: significant > 1 };
}

export function groupLines(fragments: TextFragment[]): TextLine[] {
  const usable = fragments.filter((f) => f.str.length > 0 && f.w >= 0 && f.size > 0.5);
  const sorted = [...usable].sort((a, b) => a.baseline - b.baseline || a.x - b.x);
  const lines: { frags: TextFragment[]; baseline: number; size: number; right: number }[] = [];
  for (const f of sorted) {
    if (!f.str.trim()) {
      // Les espaces seuls n'ouvrent pas de ligne mais prolongent la courante.
      const last = lines[lines.length - 1];
      if (last && Math.abs(f.baseline - last.baseline) < last.size * 0.3) last.right = Math.max(last.right, f.x + f.w);
      continue;
    }
    let target: (typeof lines)[number] | undefined;
    for (let i = lines.length - 1; i >= 0 && i >= lines.length - 6; i--) {
      const l = lines[i];
      const sizeRatio = Math.max(l.size, f.size) / Math.min(l.size, f.size);
      const sameBaseline = Math.abs(f.baseline - l.baseline) < Math.min(l.size, f.size) * 0.3;
      const gap = f.x - l.right;
      if (sameBaseline && sizeRatio < 1.3 && gap > -l.size * 0.6 && gap < Math.max(l.size, f.size) * 2.5) {
        target = l;
        break;
      }
    }
    if (target) {
      target.frags.push(f);
      target.right = Math.max(target.right, f.x + f.w);
    } else {
      lines.push({ frags: [f], baseline: f.baseline, size: f.size, right: f.x + f.w });
    }
  }
  return lines.map((l) => {
    const frags = l.frags.sort((a, b) => a.x - b.x);
    const { fontName } = dominantFont(frags);
    const rect = unionRects(frags.map((f) => ({ x: f.x, y: f.top, w: f.w, h: f.h })))!;
    const sizes = frags.map((f) => f.size).sort((a, b) => a - b);
    return {
      fragments: frags.map((f) => f.index),
      text: joinFragments(frags),
      rect,
      baseline: l.baseline,
      size: sizes[Math.floor(sizes.length / 2)],
      fontName,
    };
  });
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

export function groupBlocks(lines: TextLine[], fragments: TextFragment[]): TextBlock[] {
  const byIndex = new Map(fragments.map((f) => [f.index, f]));
  const sorted = [...lines].sort((a, b) => a.baseline - b.baseline || a.rect.x - b.rect.x);
  const groups: TextLine[][] = [];
  for (const line of sorted) {
    let best: TextLine[] | null = null;
    let bestDelta = Infinity;
    for (const g of groups) {
      const last = g[g.length - 1];
      const size = Math.max(last.size, line.size);
      if (Math.max(last.size, line.size) / Math.min(last.size, line.size) > 1.15) continue;
      if (last.fontName !== line.fontName) continue;
      const delta = line.baseline - last.baseline;
      if (delta < size * 0.8 || delta > size * 1.9) continue;
      if (g.length >= 2) {
        const spacing = g[g.length - 1].baseline - g[g.length - 2].baseline;
        if (Math.abs(delta - spacing) > size * 0.35) continue;
      }
      const left = Math.min(...g.map((l) => l.rect.x));
      const right = Math.max(...g.map((l) => l.rect.x + l.rect.w));
      const lineCenter = line.rect.x + line.rect.w / 2;
      const blockCenter = (left + right) / 2;
      const leftAligned = Math.abs(line.rect.x - left) < size * 1.2;
      const centered = Math.abs(lineCenter - blockCenter) < 3 && line.rect.x > left - size * 4;
      const overlaps = line.rect.x < right && line.rect.x + line.rect.w > left;
      if (!(leftAligned || centered) || !overlaps) continue;
      if (delta < bestDelta) {
        bestDelta = delta;
        best = g;
      }
    }
    if (best) best.push(line);
    else groups.push([line]);
  }

  return groups.map((g, i) => {
    let text = '';
    for (const l of g) {
      if (!text) text = l.text;
      else if (/[-‐]$/.test(text) && /^\p{Ll}/u.test(l.text)) text = text + l.text;
      else text = `${text} ${l.text}`;
    }
    const rect = unionRects(g.map((l) => l.rect))!;
    const size = median(g.map((l) => l.size));
    const spacings = g.slice(1).map((l, k) => l.baseline - g[k].baseline);
    const lineHeight = spacings.length ? Math.round((median(spacings) / size) * 100) / 100 : 1.2;
    let align: TextBlock['align'] = 'left';
    if (g.length >= 2) {
      const lefts = g.map((l) => l.rect.x);
      const rights = g.map((l) => l.rect.x + l.rect.w);
      const centers = g.map((l) => l.rect.x + l.rect.w / 2);
      const spread = (v: number[]) => Math.max(...v) - Math.min(...v);
      if (spread(lefts) > 3 && spread(centers) < 2) align = 'center';
      else if (spread(lefts) > 3 && spread(rights) < 1.5) align = 'right';
    }
    const frags = g.flatMap((l) => l.fragments.map((idx) => byIndex.get(idx)!)).filter(Boolean);
    const { fontName, mixed } = dominantFont(frags);
    return {
      id: `b${i}`,
      lines: g,
      text,
      rawText: g.map((l) => l.text).join('\n'),
      rect,
      size,
      fontName,
      genericFamily: frags.find((f) => f.fontName === fontName)?.genericFamily ?? 'sans-serif',
      lineHeight: Math.min(3, Math.max(0.8, lineHeight)),
      align,
      fragmentIndices: frags.map((f) => f.index),
      mixedFonts: mixed,
    };
  });
}

/* ------------------------------------------------------------------ */
/* Extraction pdf.js                                                   */
/* ------------------------------------------------------------------ */

interface PdfjsTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  fontName: string;
  hasEOL: boolean;
}

const cache = new Map<string, Promise<PageText>>();

export function extractPageText(sourceId: string, index: number): Promise<PageText> {
  const key = `${sourceId}:${index}`;
  let p = cache.get(key);
  if (!p) {
    p = computePageText(sourceId, index);
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return p;
}

export function clearTextCache(sourceId?: string): void {
  for (const key of cache.keys()) if (!sourceId || key.startsWith(`${sourceId}:`)) cache.delete(key);
}

async function computePageText(sourceId: string, index: number): Promise<PageText> {
  const page = await getPage(sourceId, index);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const fragments: TextFragment[] = [];
  content.items.forEach((raw, i) => {
    if (!('str' in raw)) return;
    const item = raw as PdfjsTextItem;
    if (!item.str) return;
    const style = content.styles[item.fontName];
    if (style?.vertical) return;
    const tx = pdfjs.Util.transform(viewport.transform, item.transform) as number[];
    const angle = Math.atan2(tx[1], tx[0]);
    if (Math.abs(angle) > 0.02) return;
    const size = Math.hypot(tx[2], tx[3]);
    if (!Number.isFinite(size) || size <= 0) return;
    const ascent = style?.ascent ? style.ascent : style?.descent ? 1 + style.descent : 0.8;
    const descent = style?.descent ? style.descent : ascent - 1;
    const baseline = tx[5];
    const w = Math.abs(item.width * viewport.scale);
    fragments.push({
      index: i,
      str: item.str,
      x: tx[4],
      top: baseline - ascent * size,
      w,
      h: (ascent - descent) * size,
      baseline,
      size,
      fontName: item.fontName,
      genericFamily: style?.fontFamily ?? 'sans-serif',
    });
  });
  const lines = groupLines(fragments);
  const blocks = groupBlocks(lines, fragments);
  const charCount = fragments.reduce((n, f) => n + f.str.trim().length, 0);
  return { fragments, lines, blocks, charCount };
}

export interface PdfFontInfo {
  name: string;
  bold: boolean;
  italic: boolean;
  serif: boolean;
  mono: boolean;
}

/**
 * Nom réel d'une police (disponible une fois la page rendue au moins une fois).
 */
export async function getFontInfo(sourceId: string, index: number, fontName: string): Promise<PdfFontInfo | null> {
  const page = await getPage(sourceId, index);
  try {
    if (!page.commonObjs.has(fontName)) return null;
    const font = page.commonObjs.get(fontName) as {
      name?: string;
      bold?: boolean;
      black?: boolean;
      italic?: boolean;
      isSerifFont?: boolean;
      isMonospace?: boolean;
    } | null;
    if (!font) return null;
    return {
      name: font.name ?? '',
      bold: Boolean(font.bold || font.black),
      italic: Boolean(font.italic),
      serif: Boolean(font.isSerifFont),
      mono: Boolean(font.isMonospace),
    };
  } catch {
    return null;
  }
}
