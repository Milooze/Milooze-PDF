/**
 * Moteur de comparaison original (PDF brut importé) ↔ version raffinée :
 * correspondance des pages, diff mot à mot positionné et décalages de mise
 * en page, diff pixel.
 */
import { diffArrays } from 'diff';
import type { PageModel, Rect } from '@/state/types';
import { unionRects } from '@/engine/geometry';
import type { Token } from './model';

export type RowKind = 'kept' | 'moved' | 'inserted' | 'deleted';

export interface DiffRow {
  key: string;
  kind: RowKind;
  /** Index dans la version raffinée (null si supprimée). */
  currentIndex: number | null;
  page: PageModel | null;
  /** Index dans le PDF d'origine (null si insérée). */
  originalIndex: number | null;
}

export function mapPages(pages: PageModel[], primaryId: string | null, originalCount: number): DiffRow[] {
  const rows: DiffRow[] = [];
  const used = new Set<number>();
  pages.forEach((page, i) => {
    const fromPrimary = page.source && page.source.sourceId === primaryId;
    const originalIndex = fromPrimary ? page.source!.index : null;
    if (originalIndex !== null) used.add(originalIndex);
    rows.push({
      key: page.id,
      kind: originalIndex === null ? 'inserted' : originalIndex !== i ? 'moved' : 'kept',
      currentIndex: i,
      page,
      originalIndex,
    });
  });
  // Les pages d'origine retirées sont insérées après leur prédécesseur d'origine le plus proche.
  for (let k = 0; k < originalCount; k++) {
    if (used.has(k)) continue;
    let at = 0;
    for (let j = rows.length - 1; j >= 0; j--) {
      const oi = rows[j].originalIndex;
      if (oi !== null && oi < k) {
        at = j + 1;
        break;
      }
    }
    rows.splice(at, 0, { key: `deleted-${k}`, kind: 'deleted', currentIndex: null, page: null, originalIndex: k });
  }
  // « Déplacée » : pages hors de la plus longue sous-suite croissante des index d'origine.
  const kept = longestIncreasing(rows.filter((r) => r.kind !== 'inserted' && r.kind !== 'deleted').map((r) => r.originalIndex!));
  for (const r of rows) {
    if (r.kind === 'moved' || r.kind === 'kept') r.kind = kept.has(r.originalIndex!) ? 'kept' : 'moved';
  }
  return rows;
}

/** Valeurs appartenant à une plus longue sous-suite strictement croissante. */
export function longestIncreasing(values: number[]): Set<number> {
  const tails: number[] = [];
  const tailIdx: number[] = [];
  const prev: number[] = new Array(values.length).fill(-1);
  values.forEach((v, i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid] < v) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = v;
    tailIdx[lo] = i;
    prev[i] = lo > 0 ? tailIdx[lo - 1] : -1;
  });
  const out = new Set<number>();
  let k = tails.length ? tailIdx[tails.length - 1] : -1;
  while (k >= 0) {
    out.add(values[k]);
    k = prev[k];
  }
  return out;
}

export interface TextChange {
  before: string;
  after: string;
  removed: Token[];
  added: Token[];
}

export interface TextDiffResult {
  removed: Token[];
  added: Token[];
  /** Mots identiques mais déplacés : [avant, après]. */
  shifted: [Token, Token][];
  removedText: string[];
  addedText: string[];
  /** Segments appariés (suppression → ajout) pour le journal, avec leurs mots. */
  changes: TextChange[];
}

const SHIFT_TOLERANCE = 2.5;

export function diffTokens(before: Token[], after: Token[]): TextDiffResult {
  const parts = diffArrays(before, after, { comparator: (a: Token, b: Token) => a.text === b.text });
  const removed: Token[] = [];
  const added: Token[] = [];
  const shifted: [Token, Token][] = [];
  const changes: TextChange[] = [];
  let bi = 0;
  let ai = 0;
  let pendingRemoved: Token[] = [];
  const flush = (addedToks: Token[]) => {
    if (pendingRemoved.length || addedToks.length)
      changes.push({ before: pendingRemoved.map((t) => t.text).join(' '), after: addedToks.map((t) => t.text).join(' '), removed: pendingRemoved, added: addedToks });
    pendingRemoved = [];
  };
  for (const part of parts) {
    const n = part.count ?? part.value.length;
    if (part.removed) {
      const toks = before.slice(bi, bi + n);
      removed.push(...toks);
      pendingRemoved.push(...toks);
      bi += n;
    } else if (part.added) {
      const toks = after.slice(ai, ai + n);
      added.push(...toks);
      flush(toks);
      ai += n;
    } else {
      if (pendingRemoved.length) flush([]);
      for (let k = 0; k < n; k++) {
        const b = before[bi + k];
        const a = after[ai + k];
        if (Math.abs(b.rect.x - a.rect.x) > SHIFT_TOLERANCE || Math.abs(b.rect.y - a.rect.y) > SHIFT_TOLERANCE) shifted.push([b, a]);
      }
      bi += n;
      ai += n;
    }
  }
  if (pendingRemoved.length) flush([]);
  return {
    removed,
    added,
    shifted,
    removedText: removed.map((t) => t.text),
    addedText: added.map((t) => t.text),
    changes: changes.filter((c) => c.before || c.after),
  };
}

/** Fusionne les boîtes de mots voisins d'une même ligne pour un surlignage lisible. */
export function mergeBoxes(rects: Rect[]): Rect[] {
  const sorted = [...rects].sort((a, b) => a.y - b.y || a.x - b.x);
  const out: Rect[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.y - r.y) < Math.max(2, r.h * 0.3) && r.x - (last.x + last.w) < r.h * 0.9 && r.x >= last.x - 1) {
      const u = unionRects([last, r])!;
      out[out.length - 1] = u;
    } else out.push({ ...r });
  }
  return out;
}

export interface PixelDiff {
  overlay: ImageData;
  changedRatio: number;
}

/**
 * Diff pixel entre deux rendus de même taille. Vert : encre ajoutée ;
 * rouge : encre retirée ; ambre : couleur modifiée.
 */
export function pixelDiff(a: ImageData, b: ImageData, threshold = 48): PixelDiff {
  const w = Math.min(a.width, b.width);
  const h = Math.min(a.height, b.height);
  const overlay = new ImageData(w, h);
  const out = overlay.data;
  let changed = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ia = (y * a.width + x) * 4;
      const ib = (y * b.width + x) * 4;
      const la = 0.299 * a.data[ia] + 0.587 * a.data[ia + 1] + 0.114 * a.data[ia + 2];
      const lb = 0.299 * b.data[ib] + 0.587 * b.data[ib + 1] + 0.114 * b.data[ib + 2];
      const dc = Math.abs(a.data[ia] - b.data[ib]) + Math.abs(a.data[ia + 1] - b.data[ib + 1]) + Math.abs(a.data[ia + 2] - b.data[ib + 2]);
      const o = (y * w + x) * 4;
      if (Math.abs(la - lb) > threshold) {
        changed++;
        if (lb < la) {
          out[o] = 16;
          out[o + 1] = 185;
          out[o + 2] = 129;
        } else {
          out[o] = 244;
          out[o + 1] = 63;
          out[o + 2] = 94;
        }
        out[o + 3] = 150;
      } else if (dc > threshold * 2.2) {
        changed++;
        out[o] = 245;
        out[o + 1] = 158;
        out[o + 2] = 11;
        out[o + 3] = 120;
      }
    }
  }
  return { overlay, changedRatio: changed / (w * h) };
}
