/**
 * Extraction d'un tableau à partir du texte d'une zone de la page : lignes
 * par ligne de base, cellules par blanc entre fragments, colonnes par
 * recouvrement horizontal des cellules d'une ligne à l'autre.
 */
import type { Rect } from '@/state/types';
import type { TextFragment } from './text';

export interface TableCell {
  text: string;
  x0: number;
  x1: number;
}

/** Cellules d'une ligne : fragments proches réunis, blanc net = nouvelle cellule. */
function rowCells(frags: TextFragment[]): TableCell[] {
  const sorted = [...frags].sort((a, b) => a.x - b.x);
  const cells: TableCell[] = [];
  for (const f of sorted) {
    const text = f.str.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const last = cells[cells.length - 1];
    const gap = last ? f.x - last.x1 : Infinity;
    // Blanc de plus d'un corps et demi : changement de colonne.
    if (last && gap < f.size * 1.4) {
      last.text += gap > f.size * 0.18 ? ` ${text}` : text;
      last.x1 = Math.max(last.x1, f.x + f.w);
    } else cells.push({ text, x0: f.x, x1: f.x + f.w });
  }
  return cells;
}

/**
 * Tableau (lignes × colonnes) du texte contenu dans `region`. Les cellules
 * vides restent vides ; une cellule qui déborde sur deux colonnes est placée
 * dans celle qu'elle recouvre le plus.
 */
export function extractTable(fragments: TextFragment[], region: Rect): string[][] {
  const inside = fragments.filter((f) => {
    if (!f.str.trim()) return false;
    const cx = f.x + f.w / 2;
    const cy = f.top + f.h / 2;
    return cx >= region.x && cx <= region.x + region.w && cy >= region.y && cy <= region.y + region.h;
  });
  if (!inside.length) return [];

  // Lignes : lignes de base proches.
  const byBaseline = [...inside].sort((a, b) => a.baseline - b.baseline || a.x - b.x);
  const rows: TextFragment[][] = [];
  for (const f of byBaseline) {
    const row = rows[rows.length - 1];
    const ref = row?.[0];
    if (ref && Math.abs(f.baseline - ref.baseline) < Math.min(ref.size, f.size) * 0.45) row.push(f);
    else rows.push([f]);
  }
  const cellRows = rows.map(rowCells).filter((r) => r.length);

  // Colonnes : bandes horizontales réunissant les cellules qui se recouvrent.
  const intervals = cellRows.flat().map((c) => [c.x0, c.x1] as [number, number]).sort((a, b) => a[0] - b[0]);
  const bands: [number, number][] = [];
  for (const [a, b] of intervals) {
    const last = bands[bands.length - 1];
    if (last && a <= last[1] + 0.5) last[1] = Math.max(last[1], b);
    else bands.push([a, b]);
  }
  // Une cellule large (titre fusionné) peut réunir des colonnes : on ne garde
  // alors que les bandes des lignes les plus détaillées.
  const maxCells = Math.max(...cellRows.map((r) => r.length));
  let columns = bands;
  if (bands.length < maxCells) {
    const detailed = cellRows.filter((r) => r.length === maxCells);
    columns = detailed[0].map((_, i) => {
      const xs = detailed.map((r) => r[i]);
      return [Math.min(...xs.map((c) => c.x0)), Math.max(...xs.map((c) => c.x1))] as [number, number];
    });
  }

  const overlap = (c: TableCell, [a, b]: [number, number]) => Math.min(c.x1, b) - Math.max(c.x0, a);
  const distance = (c: TableCell, [a, b]: [number, number]) => Math.abs((c.x0 + c.x1) / 2 - (a + b) / 2);
  return cellRows.map((cells) => {
    const out = new Array<string>(columns.length).fill('');
    for (const c of cells) {
      let best = 0;
      let bestScore = -Infinity;
      columns.forEach((col, i) => {
        const o = overlap(c, col);
        const score = o > 0 ? o : -distance(c, col);
        if (score > bestScore) {
          bestScore = score;
          best = i;
        }
      });
      out[best] = out[best] ? `${out[best]} ${c.text}` : c.text;
    }
    return out;
  });
}

/** Valeur numérique d'une cellule (« 1 234,5 », « 0,25 ») ou null (codes, références, texte). */
export function cellNumber(text: string): number | null {
  const t = text.replace(/[\s  ]/g, '');
  if (!/^-?\d+([.,]\d+)?$/.test(t)) return null;
  // Zéro en tête (« 007 ») ou trop long : c'est un code, pas un nombre.
  if (/^-?0\d/.test(t) || t.replace(/[-.,]/g, '').length > 15) return null;
  const n = Number(t.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/** Texte tabulé (coller dans un tableur). */
export function tableToTsv(rows: string[][]): string {
  return rows.map((r) => r.map((c) => c.replace(/[\t\n]+/g, ' ')).join('\t')).join('\n');
}
