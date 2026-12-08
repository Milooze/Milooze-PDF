/**
 * Recherche dans le document : texte d'origine du PDF (blocs non modifiés)
 * et blocs de texte de la couche d'édition. Sans tenir compte des accents ni
 * de la casse par défaut (« batiment » trouve « Bâtiment »), un blanc de la
 * requête correspond à n'importe quel blanc du texte, saut de ligne compris.
 *
 * Chaque résultat porte sa zone sur la page (surlignage, défilement) et de
 * quoi le remplacer : le bloc d'origine (converti en bloc éditable, styles
 * conservés) ou l'élément de texte.
 */
import type { PageModel, Rect, TextElement } from '@/state/types';
import type { PageText, TextBlock, TextFragment } from './text';
import { canvasMeasurer, layoutText, measureLine, type Measurer } from './textLayout';
import { styledSegments } from './richText';

export interface SearchOptions {
  /** Respecter la casse et les accents. */
  matchCase: boolean;
  /** Mot entier seulement. */
  wholeWord: boolean;
}

export interface SearchMatch {
  /** Identifiant stable dans une liste de résultats. */
  key: string;
  pageId: string;
  pageIndex: number;
  kind: 'block' | 'element';
  /** Bloc d'origine (kind = block) ou élément de texte (kind = element). */
  targetId: string;
  /** Rang de l'occurrence dans son bloc / élément. */
  occurrence: number;
  /** Plage dans le texte cherché du bloc / de l'élément. */
  start: number;
  end: number;
  /** Zones surlignées (une par ligne), espace de base de la page. */
  rects: Rect[];
  /** Extrait lisible autour du résultat. */
  before: string;
  match: string;
  after: string;
}

/* ------------------------------------------------------------------ */
/* Normalisation                                                       */
/* ------------------------------------------------------------------ */

export interface Normalized {
  text: string;
  /** Pour chaque caractère normalisé : indice du caractère d'origine. */
  map: number[];
}

/** Texte comparable (sans accents ni casse si demandé), avec correspondance vers l'original. */
export function normalizeForSearch(text: string, matchCase: boolean): Normalized {
  let out = '';
  const map: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    let n: string;
    if (/\s/.test(ch)) n = ' ';
    else if (matchCase) n = ch;
    else n = ch.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    // Ligatures typographiques décomposées : « ﬁ » se cherche comme « fi ».
    if (!matchCase) n = n.replace(/ﬀ/g, 'ff').replace(/ﬁ/g, 'fi').replace(/ﬂ/g, 'fl').replace(/ﬃ/g, 'ffi').replace(/ﬄ/g, 'ffl').replace(/œ/g, 'oe').replace(/æ/g, 'ae');
    for (const c of n) {
      out += c;
      map.push(i);
    }
  }
  return { text: out, map };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Expression de recherche (null si la requête est vide). */
export function searchPattern(query: string, opts: SearchOptions): RegExp | null {
  const q = normalizeForSearch(query.trim(), opts.matchCase).text;
  if (!q) return null;
  const body = q
    .split(/ +/)
    .map(escapeRegExp)
    .join('\\s+');
  const word = opts.wholeWord ? `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])` : body;
  return new RegExp(word, 'gu');
}

/** Occurrences [début, fin) (indices du texte d'origine). */
export function findAll(text: string, pattern: RegExp, matchCase: boolean): [number, number][] {
  const norm = normalizeForSearch(text, matchCase);
  const out: [number, number][] = [];
  pattern.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(norm.text))) {
    if (!m[0].length) {
      pattern.lastIndex++;
      continue;
    }
    const a = norm.map[m.index];
    const b = norm.map[m.index + m[0].length - 1] + 1;
    out.push([a, b]);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Texte d'un bloc d'origine, caractère par caractère                  */
/* ------------------------------------------------------------------ */

export interface BlockChars {
  text: string;
  /** Boîte de chaque caractère (null : blanc inséré entre deux fragments ou saut de ligne). */
  boxes: (Rect | null)[];
  /** Ligne de chaque caractère. */
  lines: number[];
}

/**
 * Texte d'un bloc tel qu'il est lu (une ligne du PDF par ligne, blanc entre
 * fragments espacés) et boîte de chaque caractère, répartie dans la largeur
 * de son fragment.
 */
export function blockChars(block: TextBlock, fragments: Map<number, TextFragment>): BlockChars {
  let text = '';
  const boxes: (Rect | null)[] = [];
  const lines: number[] = [];
  block.lines.forEach((line, li) => {
    if (li > 0) {
      text += '\n';
      boxes.push(null);
      lines.push(li);
    }
    const frags = line.fragments
      .map((i) => fragments.get(i))
      .filter((f): f is TextFragment => !!f)
      .sort((a, b) => a.x - b.x);
    let prev: TextFragment | null = null;
    for (const f of frags) {
      if (prev) {
        const gap = f.x - (prev.x + prev.w);
        if (gap > Math.min(prev.size, f.size) * 0.18 && !/\s$/.test(text) && !/^\s/.test(f.str)) {
          text += ' ';
          boxes.push(null);
          lines.push(li);
        }
      }
      const chars = [...f.str];
      const n = chars.length || 1;
      chars.forEach((ch, i) => {
        const box = { x: f.x + (f.w * i) / n, y: f.top, w: f.w / n, h: f.h };
        // Une unité UTF-16 par entrée (caractères hors plan de base : deux entrées, même boîte).
        for (let k = 0; k < ch.length; k++) {
          text += ch[k];
          boxes.push(box);
          lines.push(li);
        }
      });
      prev = f;
    }
  });
  return { text, boxes, lines };
}

/** Zones d'une plage de caractères, une par ligne. */
function rangeRects(boxes: (Rect | null)[], lines: number[], a: number, b: number): Rect[] {
  const byLine = new Map<number, Rect>();
  for (let i = a; i < b; i++) {
    const box = boxes[i];
    if (!box) continue;
    const r = byLine.get(lines[i]);
    if (!r) byLine.set(lines[i], { ...box });
    else {
      const x0 = Math.min(r.x, box.x);
      const y0 = Math.min(r.y, box.y);
      const x1 = Math.max(r.x + r.w, box.x + box.w);
      const y1 = Math.max(r.y + r.h, box.y + box.h);
      byLine.set(lines[i], { x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    }
  }
  return [...byLine.values()];
}

/* ------------------------------------------------------------------ */
/* Texte d'un élément, caractère par caractère                         */
/* ------------------------------------------------------------------ */

/** Boîte de chaque caractère d'un élément de texte (mise en page réelle). */
export function elementChars(el: Pick<TextElement, 'text' | 'style' | 'runs' | 'rect'>, measurer: Measurer = canvasMeasurer): BlockChars {
  const layout = layoutText(el.text, el.style, el.rect.w, measurer, el.runs);
  const boxes: (Rect | null)[] = new Array(el.text.length).fill(null);
  const lines: number[] = new Array(el.text.length).fill(0);
  let cursor = 0;
  layout.lines.forEach((line, li) => {
    const at = line.text ? el.text.indexOf(line.text, cursor) : cursor;
    const start = at < 0 ? cursor : at;
    const spans = line.spans ?? [{ text: line.text, style: el.style, x: 0, width: line.width }];
    let offset = start;
    for (const sp of spans) {
      for (let i = 0; i < sp.text.length; i++) {
        const x0 = measureLine(sp.text.slice(0, i), sp.style, measurer);
        const x1 = measureLine(sp.text.slice(0, i + 1), sp.style, measurer);
        const size = sp.style.fontSize;
        boxes[offset + i] = { x: el.rect.x + line.x + sp.x + x0, y: el.rect.y + line.baseline - size * 0.82, w: Math.max(0.5, x1 - x0), h: size * 1.05 };
        lines[offset + i] = li;
      }
      offset += sp.text.length;
    }
    cursor = start + line.text.length;
    // Saut de ligne (ou blanc de césure) qui suit la ligne.
    while (cursor < el.text.length && /\s/.test(el.text[cursor]) && cursor < start + line.text.length + 1) {
      lines[cursor] = li;
      cursor++;
    }
  });
  return { text: el.text, boxes, lines };
}

/* ------------------------------------------------------------------ */
/* Recherche dans une page                                             */
/* ------------------------------------------------------------------ */

const EXCERPT = 28;

function excerpt(text: string, a: number, b: number) {
  const flat = (s: string) => s.replace(/\s+/g, ' ');
  const s = Math.max(0, a - EXCERPT);
  const e = Math.min(text.length, b + EXCERPT);
  return {
    before: (s > 0 ? '…' : '') + flat(text.slice(s, a)).replace(/^ /, ''),
    match: flat(text.slice(a, b)),
    after: flat(text.slice(b, e)).replace(/ $/, '') + (e < text.length ? '…' : ''),
  };
}

/** Fragments d'origine remplacés par un bloc de la couche d'édition. */
export function replacedIndices(page: Pick<PageModel, 'elements'>): Set<number> {
  const set = new Set<number>();
  for (const el of page.elements) if (el.type === 'text' && el.origin) el.origin.itemIndices.forEach((i) => set.add(i));
  return set;
}

/**
 * Résultats d'une page : d'abord les blocs d'origine non modifiés, puis les
 * blocs de texte de la couche d'édition, dans l'ordre de lecture (haut en bas,
 * gauche à droite).
 */
export function searchPage(
  page: Pick<PageModel, 'id' | 'elements'>,
  pageIndex: number,
  text: PageText | null,
  pattern: RegExp,
  opts: SearchOptions,
  measurer: Measurer = canvasMeasurer,
): SearchMatch[] {
  const out: SearchMatch[] = [];
  if (text) {
    const replaced = replacedIndices(page);
    const byIndex = new Map(text.fragments.map((f) => [f.index, f]));
    for (const block of text.blocks) {
      if (block.fragmentIndices.length && block.fragmentIndices.every((i) => replaced.has(i))) continue;
      const chars = blockChars(block, byIndex);
      findAll(chars.text, pattern, opts.matchCase).forEach(([a, b], k) => {
        const rects = rangeRects(chars.boxes, chars.lines, a, b);
        if (!rects.length) return;
        out.push({ key: `${page.id}:b:${block.id}:${k}`, pageId: page.id, pageIndex, kind: 'block', targetId: block.id, occurrence: k, start: a, end: b, rects, ...excerpt(chars.text, a, b) });
      });
    }
  }
  for (const el of page.elements) {
    if (el.type !== 'text' || !el.text) continue;
    const found = findAll(el.text, pattern, opts.matchCase);
    if (!found.length) continue;
    const chars = elementChars(el, measurer);
    found.forEach(([a, b], k) => {
      const rects = rangeRects(chars.boxes, chars.lines, a, b);
      out.push({
        key: `${page.id}:e:${el.id}:${k}`,
        pageId: page.id,
        pageIndex,
        kind: 'element',
        targetId: el.id,
        occurrence: k,
        start: a,
        end: b,
        rects: rects.length ? rects : [{ ...el.rect }],
        ...excerpt(el.text, a, b),
      });
    });
  }
  // Ordre de lecture.
  return out.sort((p, q) => {
    const a = p.rects[0];
    const b = q.rects[0];
    const sameLine = Math.abs(a.y - b.y) < Math.min(a.h, b.h) * 0.5;
    return sameLine ? a.x - b.x : a.y - b.y;
  });
}

/* ------------------------------------------------------------------ */
/* Remplacement dans un texte riche                                    */
/* ------------------------------------------------------------------ */

/**
 * Texte de remplacement adapté à la casse de l'occurrence quand la recherche
 * ignore la casse : « BÂTIMENT » remplacé par « hall » donne « HALL »,
 * « Bâtiment » donne « Hall ».
 */
export function matchCasing(found: string, replacement: string, matchCase: boolean): string {
  if (matchCase || !replacement) return replacement;
  const letters = found.replace(/[^\p{L}]/gu, '');
  if (letters.length > 1 && letters === letters.toUpperCase() && letters !== letters.toLowerCase()) return replacement.toUpperCase();
  const first = letters[0];
  if (first && first === first.toUpperCase() && first !== first.toLowerCase() && letters.slice(1) === letters.slice(1).toLowerCase()) {
    return replacement.charAt(0).toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

/** Styles résolus d'un élément (pour les tests et l'aperçu des remplacements). */
export function segmentsOf(el: Pick<TextElement, 'text' | 'style' | 'runs'>) {
  return styledSegments(el.text, el.style, el.runs);
}
