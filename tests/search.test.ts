/**
 * Rechercher et remplacer : normalisation (accents, casse, blancs), zones des
 * résultats sur la page, remplacement qui garde le style de l'occurrence.
 */
import { describe, expect, it } from 'vitest';
import { spliceRich, styledSegments } from '../src/engine/richText';
import { blockChars, findAll, matchCasing, normalizeForSearch, searchPage, searchPattern } from '../src/engine/search';
import { groupBlocks, groupLines, type PageText, type TextFragment } from '../src/engine/text';
import type { Measurer } from '../src/engine/textLayout';
import type { PageModel, TextElement, TextRun, TextStyle } from '../src/state/types';

const measurer: Measurer = {
  width: (t, s) => [...t].length * s.fontSize * 0.5,
  metrics: (s) => ({ ascent: s.fontSize * 0.8, descent: s.fontSize * 0.2 }),
};

let idx = 0;
const frag = (str: string, x: number, baseline: number, size = 10): TextFragment => ({
  index: idx++,
  str,
  x,
  top: baseline - size * 0.8,
  w: str.length * size * 0.5,
  h: size,
  baseline,
  size,
  fontName: 'f1',
  genericFamily: 'sans-serif',
});

function pageText(frags: TextFragment[]): PageText {
  const lines = groupLines(frags);
  return { fragments: frags, lines, blocks: groupBlocks(lines, frags), charCount: 0 };
}

const opts = { matchCase: false, wholeWord: false };
const style: TextStyle = { fontFamily: 'arimo', fontWeight: 400, italic: false, fontSize: 10, lineHeight: 1.2, letterSpacing: 0, color: '#0D4099', align: 'left' };

describe('normalisation de la recherche', () => {
  it('ignore accents, casse et ligatures, et garde la correspondance avec le texte d’origine', () => {
    const n = normalizeForSearch('Bâtiment ﬁnal', false);
    expect(n.text).toBe('batiment final');
    // « ﬁ » (un caractère) donne deux caractères qui pointent tous deux vers lui.
    expect(n.map.slice(9, 11)).toEqual([9, 9]);
    const p = searchPattern('BATIMENT', opts)!;
    expect(findAll('Le bâtiment B', p, false)).toEqual([[3, 11]]);
    expect(findAll('Le bâtiment B', searchPattern('batiment', { matchCase: true, wholeWord: false })!, true)).toEqual([]);
  });

  it('fait correspondre un blanc de la requête à un saut de ligne', () => {
    const p = searchPattern('Recommended: 8', opts)!;
    expect(findAll('Recommended:\n8 × M16', p, false)).toEqual([[0, 14]]);
  });

  it('respecte l’option « mot entier »', () => {
    const p = searchPattern('M16', { matchCase: false, wholeWord: true })!;
    expect(findAll('M16×70 M160 xM16', p, false)).toEqual([[0, 3]]);
  });
});

describe('résultats sur la page', () => {
  it('trouve dans le texte d’origine avec une zone par ligne, dans l’ordre de lecture', () => {
    idx = 0;
    const frags = [frag('Le bardage du', 50, 100), frag('bâtiment', 120, 100), frag('B est terminé', 50, 112), frag('Bâtiment C', 50, 200)];
    const text = pageText(frags);
    const page = { id: 'p1', elements: [] } as unknown as PageModel;
    const found = searchPage(page, 0, text, searchPattern('batiment b', opts)!, opts, measurer);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: 'block', match: 'bâtiment B', pageIndex: 0 });
    // Deux lignes : « bâtiment » (ligne 1) et « B » (ligne 2).
    expect(found[0].rects).toHaveLength(2);
    expect(found[0].rects[0]).toMatchObject({ x: 120, y: 92 });
    expect(found[0].rects[1].x).toBe(50);
    expect(found[0].rects[1].w).toBeCloseTo(5, 5);

    const all = searchPage(page, 0, text, searchPattern('bâtiment', opts)!, opts, measurer);
    expect(all.map((m) => m.match)).toEqual(['bâtiment', 'Bâtiment']);
  });

  it('ignore les blocs remplacés et cherche dans la couche d’édition', () => {
    idx = 0;
    const frags = [frag('Actual: 8 × M16×75', 50, 100)];
    const text = pageText(frags);
    const el = {
      id: 'el1',
      type: 'text',
      text: 'Actual: 8 × M16×80',
      style,
      rect: { x: 50, y: 90, w: 200, h: 12 },
      origin: { itemIndices: [0], originalText: 'Actual: 8 × M16×75' },
    } as unknown as TextElement;
    const page = { id: 'p1', elements: [el] } as unknown as PageModel;
    expect(searchPage(page, 0, text, searchPattern('M16×75', opts)!, opts, measurer)).toHaveLength(0);
    const found = searchPage(page, 0, text, searchPattern('M16×80', opts)!, opts, measurer);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: 'element', targetId: 'el1', start: 12, end: 18 });
    // Zone mesurée dans la mise en page de l'élément : 12 caractères à 5 pt.
    expect(found[0].rects[0].x).toBeCloseTo(50 + 12 * 5, 3);
    expect(found[0].rects[0].w).toBeCloseTo(6 * 5, 3);
  });

  it('lit le texte d’un bloc avec ses blancs entre fragments', () => {
    idx = 0;
    const frags = [frag('Recommended:', 50, 100), frag('8', 120, 100)];
    const t = pageText(frags);
    const chars = blockChars(t.blocks[0], new Map(frags.map((f) => [f.index, f])));
    expect(chars.text).toBe('Recommended: 8');
    expect(chars.boxes[12]).toBeNull();
  });
});

describe('remplacement', () => {
  it('garde la casse de l’occurrence quand la recherche l’ignore', () => {
    expect(matchCasing('BÂTIMENT', 'hall', false)).toBe('HALL');
    expect(matchCasing('Bâtiment', 'hall', false)).toBe('Hall');
    expect(matchCasing('bâtiment', 'Hall', false)).toBe('Hall');
    expect(matchCasing('Bâtiment', 'hall', true)).toBe('hall');
  });

  it('donne au texte remplacé le style de l’occurrence (même en début de ligne)', () => {
    // Ligne 1 bleue, ligne 2 « Actual: » en gras rouge.
    const text = 'Recommended: 8\nActual: 8';
    const runs: TextRun[] = [{ length: 15 }, { length: 7, color: '#CC0000', fontWeight: 700 }, { length: 2, color: '#CC0000' }];
    const a = text.indexOf('Actual');
    const next = spliceRich(text, runs, style, a, a + 6, { text: 'Réel' });
    expect(next.text).toBe('Recommended: 8\nRéel: 8');
    const segs = styledSegments(next.text, style, next.runs);
    expect(segs.find((s) => s.text.includes('Réel'))!.style).toMatchObject({ color: '#CC0000', fontWeight: 700 });
  });
});

describe('extrait d’une modification', () => {
  it('montre le mot changé avec son contexte, pas le début du bloc', async () => {
    const { changeExcerpt } = await import('../src/lib/changeExcerpt');
    const before = 'Recommended: 12 × M24×100 8.8-A2F\nActual: 12 × M24×100 in 5.6\nMat. List pos. 17 (p.1292 + p.1293)';
    const after = before.replace('Actual:', 'Réel :');
    const parts = changeExcerpt(before, after);
    expect(parts.filter((p) => p.kind === 'removed').map((p) => p.text).join('')).toContain('Actual');
    expect(parts.filter((p) => p.kind === 'added').map((p) => p.text).join('')).toContain('Réel');
    // Le contexte qui suit reste lisible (« 12 × M24×100 »).
    expect(parts.map((p) => p.text).join('')).toContain('12 × M24');
    expect(parts[0].text.startsWith('…')).toBe(true);
    expect(parts.map((p) => p.text).join('').length).toBeLessThan(120);
  });
});
