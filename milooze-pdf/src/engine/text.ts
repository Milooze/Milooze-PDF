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
  /**
   * Cellule de tableau : étendue horizontale disponible dans sa colonne
   * (jusqu'aux colonnes voisines). Le texte édité y reste sur sa ligne.
   */
  cell?: { x: number; w: number };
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

interface RawLine {
  frags: TextFragment[];
  baseline: number;
  size: number;
  left: number;
  right: number;
}

const lineBox = (l: RawLine) => ({
  left: Math.min(...l.frags.map((f) => f.x)),
  top: Math.min(...l.frags.map((f) => f.top)),
  bottom: Math.max(...l.frags.map((f) => f.top + f.h)),
});

/**
 * Rattache les « satellites » (exposants, indices, appels de note : petits
 * fragments décalés verticalement mais accolés à une ligne) à leur ligne, au
 * lieu d'en faire une ligne à part qui créerait un faux saut de ligne.
 */
function mergeSatellites(lines: RawLine[]): RawLine[] {
  const out = [...lines];
  for (let i = out.length - 1; i >= 0; i--) {
    const sat = out[i];
    const satBox = lineBox(sat);
    let host: RawLine | null = null;
    let hostDist = Infinity;
    for (const cand of out) {
      if (cand === sat || sat.size > cand.size * 0.8) continue;
      const dy = Math.abs(sat.baseline - cand.baseline);
      if (dy < cand.size * 0.08 || dy > cand.size * 0.75) continue;
      const box = lineBox(cand);
      const overlap = Math.min(satBox.bottom, box.bottom) - Math.max(satBox.top, box.top);
      if (overlap < (satBox.bottom - satBox.top) * 0.3) continue;
      // Accolé à la ligne : à droite d'un de ses fragments ou entre deux d'entre eux.
      const inside = satBox.left >= box.left - cand.size * 0.5 && satBox.left <= cand.right + cand.size * 0.6;
      if (!inside) continue;
      if (dy < hostDist) {
        hostDist = dy;
        host = cand;
      }
    }
    if (!host) continue;
    host.frags.push(...sat.frags);
    host.right = Math.max(host.right, sat.right);
    out.splice(i, 1);
  }
  return out;
}

/** Ligne de base dominante : médiane des fragments au plus grand corps (les exposants n'y pèsent pas). */
function dominantBaseline(frags: TextFragment[]): number {
  const max = Math.max(...frags.map((f) => f.size));
  const main = frags.filter((f) => f.size >= max * 0.9);
  const values = main.map((f) => f.baseline).sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)];
}

export function groupLines(fragments: TextFragment[]): TextLine[] {
  const usable = fragments.filter((f) => f.str.length > 0 && f.w >= 0 && f.size > 0.5);
  const sorted = [...usable].sort((a, b) => a.baseline - b.baseline || a.x - b.x);
  const grouped: RawLine[] = [];
  for (const f of sorted) {
    if (!f.str.trim()) {
      // Les espaces seuls n'ouvrent pas de ligne mais prolongent la courante.
      const last = grouped[grouped.length - 1];
      if (last && Math.abs(f.baseline - last.baseline) < last.size * 0.3) last.right = Math.max(last.right, f.x + f.w);
      continue;
    }
    let target: RawLine | undefined;
    for (let i = grouped.length - 1; i >= 0 && i >= grouped.length - 6; i--) {
      const l = grouped[i];
      const sizeRatio = Math.max(l.size, f.size) / Math.min(l.size, f.size);
      const sameBaseline = Math.abs(f.baseline - l.baseline) < Math.min(l.size, f.size) * 0.3;
      // Le fragment prolonge la ligne à droite ou à gauche : des lignes de base
      // qui diffèrent d'une fraction de point (OCR, légère pente) trient les
      // mots dans le désordre.
      const limit = Math.max(l.size, f.size) * 2.5;
      const after = f.x - l.right;
      const before = l.left - (f.x + f.w);
      const adjacent = (after > -l.size * 0.6 && after < limit) || (before > -l.size * 0.6 && before < limit);
      if (sameBaseline && sizeRatio < 1.3 && adjacent) {
        target = l;
        break;
      }
    }
    if (target) {
      target.frags.push(f);
      target.left = Math.min(target.left, f.x);
      target.right = Math.max(target.right, f.x + f.w);
    } else {
      grouped.push({ frags: [f], baseline: f.baseline, size: f.size, left: f.x, right: f.x + f.w });
    }
  }
  const lines = mergeSatellites(grouped).sort((a, b) => a.baseline - b.baseline || lineBox(a).left - lineBox(b).left);
  return lines.map((l) => lineFromFragments(l.frags));
}

function lineFromFragments(fragments: TextFragment[]): TextLine {
  const frags = [...fragments].sort((a, b) => a.x - b.x);
  const { fontName } = dominantFont(frags);
  const rect = unionRects(frags.map((f) => ({ x: f.x, y: f.top, w: f.w, h: f.h })))!;
  const sizes = frags.map((f) => f.size).sort((a, b) => a - b);
  return {
    fragments: frags.map((f) => f.index),
    text: joinFragments(frags),
    rect,
    baseline: dominantBaseline(frags),
    size: sizes[Math.floor(sizes.length / 2)],
    fontName,
  };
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
  /** Polices (significatives) d'une ligne. */
  const fontsOf = new Map<TextLine, Set<string>>();
  for (const l of sorted) {
    const set = new Set<string>();
    for (const i of l.fragments) {
      const f = byIndex.get(i);
      if (f && f.str.trim()) set.add(f.fontName);
    }
    fontsOf.set(l, set);
  }
  for (const line of sorted) {
    let best: TextLine[] | null = null;
    let bestDelta = Infinity;
    const lineFonts = fontsOf.get(line)!;
    for (const g of groups) {
      const last = g[g.length - 1];
      const size = Math.max(last.size, line.size);
      if (Math.max(last.size, line.size) / Math.min(last.size, line.size) > 1.15) continue;
      // Même police dominante, ou au moins une police en commun (libellé en
      // gras suivi de sa valeur en romain : un seul encadré, pas deux blocs).
      const lastFonts = fontsOf.get(last)!;
      if (last.fontName !== line.fontName && ![...lineFonts].some((f) => lastFonts.has(f))) continue;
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

  const tabular = splitTabularGroups(groups, byIndex);
  const cells = [...tabular.cells, ...splitTableColumns(tabular.rest, sorted)].sort(
    (a, b) => a.lines[0].baseline - b.lines[0].baseline || a.lines[0].rect.x - b.lines[0].rect.x,
  );

  return cells.map(({ lines: g, cell, align: cellAlign }, i) => {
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
    let align: TextBlock['align'] = cellAlign ?? 'left';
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
      ...(cell ? { cell } : {}),
    };
  });
}

interface Gutter {
  x0: number;
  x1: number;
}

/** Fragments encrés d'une ligne, de gauche à droite. */
function inkOf(line: TextLine, byIndex: Map<number, TextFragment>): TextFragment[] {
  return line.fragments
    .map((i) => byIndex.get(i))
    .filter((f): f is TextFragment => !!f && !!f.str.trim())
    .sort((a, b) => a.x - b.x);
}

/** Blancs de plus d'un corps et demi entre fragments : séparations de colonnes possibles. */
function wideGaps(line: TextLine, byIndex: Map<number, TextFragment>): Gutter[] {
  const ink = inkOf(line, byIndex);
  const out: Gutter[] = [];
  for (let i = 1; i < ink.length; i++) {
    const end = Math.max(...ink.slice(0, i).map((f) => f.x + f.w));
    if (ink[i].x - end > line.size * 1.5) out.push({ x0: end, x1: ink[i].x });
  }
  return out;
}

/**
 * Gouttières d'un tableau dont pdf.js a fusionné chaque rangée en une ligne :
 * bandes verticales libres d'encre dans toutes les lignes, ouvertes par un
 * grand blanc dans la plupart d'entre elles. Null si le groupe est du texte
 * courant.
 */
export function tableGutters(lines: TextLine[], byIndex: Map<number, TextFragment>): Gutter[] | null {
  if (lines.length < 2) return null;
  const gaps = lines.map((l) => wideGaps(l, byIndex));
  if (gaps.filter((g) => g.length).length < Math.max(2, Math.ceil(lines.length * 0.6))) return null;
  const inks = lines.map((l) => inkOf(l, byIndex));
  const size = median(lines.map((l) => l.size));
  const gutters: Gutter[] = [];
  for (const c of gaps.flat().sort((a, b) => a.x0 - b.x0)) {
    if (gutters.some((g) => Math.min(g.x1, c.x1) - Math.max(g.x0, c.x0) > 0)) continue;
    let lo = c.x0;
    let hi = c.x1;
    let hits = 0;
    let contradicted = false;
    lines.forEach((_, i) => {
      const g = gaps[i].find((x) => Math.min(x.x1, hi) - Math.max(x.x0, lo) > size * 0.3);
      if (g) {
        hits++;
        lo = Math.max(lo, g.x0);
        hi = Math.min(hi, g.x1);
      } else if (inks[i].some((f) => f.x < hi - 0.5 && f.x + f.w > lo + 0.5)) contradicted = true;
    });
    if (!contradicted && hits >= Math.max(2, Math.ceil(lines.length * 0.5)) && hi - lo > size * 0.5) gutters.push({ x0: lo, x1: hi });
  }
  return gutters.length ? gutters.sort((a, b) => a.x0 - b.x0) : null;
}

/** Découpe une ligne sur des gouttières : une ligne par cellule non vide (index de colonne). */
function cutLine(line: TextLine, gutters: Gutter[], byIndex: Map<number, TextFragment>): { col: number; line: TextLine }[] {
  const cols = new Map<number, TextFragment[]>();
  for (const f of inkOf(line, byIndex)) {
    const cx = f.x + f.w / 2;
    const col = gutters.filter((g) => cx > (g.x0 + g.x1) / 2).length;
    cols.set(col, [...(cols.get(col) ?? []), f]);
  }
  return [...cols].map(([col, frags]) => ({ col, line: lineFromFragments(frags) }));
}

/**
 * Tableaux dont les rangées sont fusionnées (pdf.js comble les blancs par des
 * espaces) : chaque rangée est découpée en cellules sur les gouttières
 * communes, les en-têtes posés juste au-dessus aussi.
 */
function splitTabularGroups(groups: TextLine[][], byIndex: Map<number, TextFragment>): { cells: CellGroup[]; rest: TextLine[][] } {
  const cells: CellGroup[] = [];
  const used = new Set<TextLine[]>();
  for (const g of groups) {
    const gutters = tableGutters(g, byIndex);
    if (!gutters) continue;
    const size = median(g.map((l) => l.size));
    const top = Math.min(...g.map((l) => l.rect.y));
    const bottom = Math.max(...g.map((l) => l.rect.y + l.rect.h));
    // En-têtes (ou total) : lignes voisines sans encre dans les gouttières.
    const extra = groups.filter((o) => {
      if (o === g || used.has(o) || o.length > 2) return false;
      const oTop = Math.min(...o.map((l) => l.rect.y));
      const oBottom = Math.max(...o.map((l) => l.rect.y + l.rect.h));
      const near = oBottom <= top + 1 ? top - oBottom : oTop - bottom;
      if (near < -1 || near > size * 2.5) return false;
      // Un en-tête peut déborder dans une gouttière, jamais en franchir le milieu.
      return o.every((l) => inkOf(l, byIndex).every((f) => gutters.every((gt) => !(f.x < (gt.x0 + gt.x1) / 2 && f.x + f.w > (gt.x0 + gt.x1) / 2)))) && o.some((l) => wideGaps(l, byIndex).length);
    });
    used.add(g);
    extra.forEach((o) => used.add(o));
    const pieces = [...g, ...extra.flat()].flatMap((l) => cutLine(l, gutters, byIndex).map((p) => ({ ...p, header: !g.includes(l) })));
    const ncols = gutters.length + 1;
    for (let col = 0; col < ncols; col++) {
      const inCol = pieces.filter((p) => p.col === col);
      if (!inCol.length) continue;
      const body = inCol.filter((p) => !p.header).map((p) => p.line);
      const ref = body.length ? body : inCol.map((p) => p.line);
      const lefts = ref.map((l) => l.rect.x);
      const rights = ref.map((l) => l.rect.x + l.rect.w);
      const centers = ref.map((l) => l.rect.x + l.rect.w / 2);
      const align: TextBlock['align'] = ref.length < 2 || spreadOf(lefts) <= 1.5 ? 'left' : spreadOf(rights) <= 1.5 ? 'right' : spreadOf(centers) <= 2 ? 'center' : 'left';
      const pad = size * 0.6;
      const inkLeft = Math.min(...inCol.map((p) => p.line.rect.x));
      const inkRight = Math.max(...inCol.map((p) => p.line.rect.x + p.line.rect.w));
      const x = col > 0 ? Math.min(inkLeft, gutters[col - 1].x0 + pad) : inkLeft;
      const x1 = col < gutters.length ? Math.max(inkRight, gutters[col].x1 - pad) : inkRight;
      for (const p of inCol) {
        // En-tête : aligné comme la colonne s'il en épouse le bord.
        let a = align;
        if (p.header) {
          const l = p.line;
          a = align === 'right' && Math.abs(l.rect.x + l.rect.w - Math.max(...rights)) <= 1.5 ? 'right' : align === 'center' && Math.abs(l.rect.x + l.rect.w / 2 - median(centers)) <= 2 ? 'center' : 'left';
        }
        cells.push({ lines: [p.line], cell: { x, w: x1 - x }, align: a });
      }
    }
  }
  return { cells, rest: groups.filter((g) => !used.has(g)) };
}

interface CellGroup {
  lines: TextLine[];
  cell?: { x: number; w: number };
  align?: TextBlock['align'];
}

const spreadOf = (v: number[]) => Math.max(...v) - Math.min(...v);
const wordCount = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;

/**
 * Colonnes de tableau : un groupe de lignes courtes dont chaque ligne a des
 * voisines sur la même ligne de base (les autres cellules de la rangée) est
 * une colonne, pas un paragraphe. Elle est découpée en cellules (une par
 * ligne) qui gardent l'alignement de la colonne et l'espace disponible
 * jusqu'aux colonnes voisines ; les en-têtes posés au-dessus en profitent.
 */
export function splitTableColumns(groups: TextLine[][], allLines: TextLine[]): CellGroup[] {
  const extent = (g: TextLine[]) => ({ left: Math.min(...g.map((l) => l.rect.x)), right: Math.max(...g.map((l) => l.rect.x + l.rect.w)) });
  const rowSiblings = (l: TextLine, left: number, right: number) =>
    allLines.filter((o) => o !== l && Math.abs(o.baseline - l.baseline) < Math.min(o.size, l.size) * 0.35 && (o.rect.x >= right - 0.5 || o.rect.x + o.rect.w <= left + 0.5));
  /** Espace libre jusqu'aux cellules voisines, commun à toutes les lignes. */
  const room = (g: TextLine[], left: number, right: number) => {
    let lo = -Infinity;
    let hi = Infinity;
    for (const l of g) {
      for (const o of rowSiblings(l, left, right)) {
        const pad = Math.max(l.size, o.size) * 0.6;
        if (o.rect.x + o.rect.w <= left + 0.5) lo = Math.max(lo, o.rect.x + o.rect.w + pad);
        else hi = Math.min(hi, o.rect.x - pad);
      }
    }
    const x = Number.isFinite(lo) ? Math.min(lo, left) : left;
    const x1 = Number.isFinite(hi) ? Math.max(hi, right) : right;
    return { x, w: x1 - x };
  };
  const columnAlign = (g: TextLine[]): TextBlock['align'] => {
    const lefts = g.map((l) => l.rect.x);
    const rights = g.map((l) => l.rect.x + l.rect.w);
    const centers = g.map((l) => l.rect.x + l.rect.w / 2);
    if (spreadOf(lefts) <= 1.5) return 'left';
    if (spreadOf(rights) <= 1.5) return 'right';
    if (spreadOf(centers) <= 2) return 'center';
    return 'left';
  };

  const out: CellGroup[] = [];
  const columns: { left: number; right: number; top: number; bottom: number; size: number; cell: { x: number; w: number } }[] = [];
  const pending: TextLine[][] = [];
  for (const g of groups) {
    if (g.length < 2) {
      pending.push(g);
      continue;
    }
    const { left, right } = extent(g);
    const withSiblings = g.filter((l) => rowSiblings(l, left, right).length > 0).length;
    const words = g.map((l) => wordCount(l.text)).sort((a, b) => a - b)[g.length >> 1];
    const isColumn = withSiblings >= Math.max(2, Math.ceil(g.length * 0.67)) && words <= 4;
    if (!isColumn) {
      out.push({ lines: g });
      continue;
    }
    const cell = room(g, left, right);
    const align = columnAlign(g);
    const size = median(g.map((l) => l.size));
    columns.push({ left, right, top: Math.min(...g.map((l) => l.rect.y)), bottom: Math.max(...g.map((l) => l.rect.y + l.rect.h)), size, cell });
    for (const l of g) out.push({ lines: [l], cell, align });
  }
  // Ligne isolée (en-tête, total) dans l'axe d'une colonne, juste au-dessus ou au-dessous.
  for (const g of pending) {
    const l = g[0];
    const col = columns.find((c) => {
      const overlap = Math.min(c.right, l.rect.x + l.rect.w) - Math.max(c.left, l.rect.x);
      const near = l.rect.y + l.rect.h <= c.top + 1 ? c.top - (l.rect.y + l.rect.h) : l.rect.y - c.bottom;
      return overlap > Math.min(c.right - c.left, l.rect.w) * 0.5 && near >= -1 && near <= c.size * 2.5 && rowSiblings(l, l.rect.x, l.rect.x + l.rect.w).length > 0;
    });
    if (!col) {
      out.push({ lines: g });
      continue;
    }
    const right = l.rect.x + l.rect.w;
    const align: TextBlock['align'] = Math.abs(right - col.right) <= 1.5 && Math.abs(l.rect.x - col.left) > 1.5 ? 'right' : Math.abs(l.rect.x + l.rect.w / 2 - (col.left + col.right) / 2) <= 2 && Math.abs(l.rect.x - col.left) > 1.5 ? 'center' : 'left';
    const x = Math.min(col.cell.x, l.rect.x);
    out.push({ lines: g, cell: { x, w: Math.max(col.cell.x + col.cell.w, right) - x }, align });
  }
  // Ordre de lecture d'origine (haut en bas, gauche à droite).
  return out.sort((a, b) => a.lines[0].baseline - b.lines[0].baseline || a.lines[0].rect.x - b.lines[0].rect.x);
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
