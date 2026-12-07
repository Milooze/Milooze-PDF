/**
 * Plages de pages saisies par l'utilisateur : « 1-3, 5, 8- » (pages numérotées
 * à partir de 1, « 8- » jusqu'à la fin, « -3 » depuis le début).
 */

export interface ParsedRanges {
  /** Groupes (une plage saisie = un groupe), indices à partir de 0, dans l'ordre saisi. */
  groups: number[][];
  /** Toutes les pages, sans doublon, dans l'ordre du document. */
  pages: number[];
  error: string | null;
}

export function parsePageRanges(input: string, total: number): ParsedRanges {
  const groups: number[][] = [];
  const text = input.trim();
  if (!text) return { groups: [], pages: [], error: 'Indiquez des pages, par exemple 1-3, 5' };
  for (const raw of text.split(/[,;]+/)) {
    const part = raw.trim();
    if (!part) continue;
    const m = /^(\d*)\s*[-–à]\s*(\d*)$/.exec(part) ?? /^(\d+)$/.exec(part);
    if (!m) return { groups: [], pages: [], error: `« ${part} » n’est pas une page ni une plage` };
    let a: number;
    let b: number;
    if (m.length === 2) a = b = Number(m[1]);
    else {
      a = m[1] ? Number(m[1]) : 1;
      b = m[2] ? Number(m[2]) : total;
    }
    if (a < 1 || b < 1) return { groups: [], pages: [], error: 'Les pages commencent à 1' };
    if (a > total || b > total) return { groups: [], pages: [], error: `Le document n’a que ${total} page${total > 1 ? 's' : ''}` };
    const step = a <= b ? 1 : -1;
    const g: number[] = [];
    for (let p = a; step > 0 ? p <= b : p >= b; p += step) g.push(p - 1);
    groups.push(g);
  }
  if (!groups.length) return { groups: [], pages: [], error: 'Indiquez des pages, par exemple 1-3, 5' };
  const pages = [...new Set(groups.flat())].sort((x, y) => x - y);
  return { groups, pages, error: null };
}

/** Plage lisible d'une liste d'indices (0-based) : « 1-3, 5 ». */
export function formatPageRanges(indices: number[]): string {
  const sorted = [...new Set(indices)].sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    out.push(i === j ? `${sorted[i] + 1}` : `${sorted[i] + 1}-${sorted[j] + 1}`);
    i = j + 1;
  }
  return out.join(', ');
}

/** Découpe une liste de pages en lots de `size` pages. */
export function chunk<T>(items: T[], size: number): T[][] {
  const n = Math.max(1, Math.floor(size));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
  return out;
}
