import { describe, expect, it } from 'vitest';
import { groupBlocks, groupLines, type TextFragment } from '../src/engine/text';
import { fitFontSize, layoutText, wrapParagraph, type Measurer } from '../src/engine/textLayout';
import type { TextStyle } from '../src/state/types';

let idx = 0;
const frag = (str: string, x: number, baseline: number, size = 10, font = 'f1'): TextFragment => ({
  index: idx++,
  str,
  x,
  top: baseline - size * 0.8,
  w: str.length * size * 0.5,
  h: size,
  baseline,
  size,
  fontName: font,
  genericFamily: 'sans-serif',
});

describe('regroupement du texte', () => {
  it('assemble les fragments en lignes puis en paragraphe', () => {
    idx = 0;
    const frags = [
      frag('Bonjour', 50, 100),
      frag('le monde', 90, 100),
      frag('deuxième ligne', 50, 112),
      frag('troisième ligne', 50, 124),
      frag('Titre', 50, 60, 18, 'f2'),
    ];
    const lines = groupLines(frags);
    expect(lines.map((l) => l.text)).toEqual(['Titre', 'Bonjour le monde', 'deuxième ligne', 'troisième ligne']);
    const blocks = groupBlocks(lines, frags);
    expect(blocks).toHaveLength(2);
    const para = blocks.find((b) => b.lines.length === 3)!;
    expect(para.text).toBe('Bonjour le monde deuxième ligne troisième ligne');
    expect(para.lineHeight).toBeCloseTo(1.2, 2);
  });

  it('sépare deux colonnes à la même hauteur', () => {
    idx = 0;
    const frags = [frag('Gauche', 40, 100), frag('Droite', 400, 100)];
    expect(groupLines(frags)).toHaveLength(2);
  });

  it('recolle les mots coupés par un trait d’union en fin de ligne', () => {
    idx = 0;
    const frags = [frag('auto-', 50, 100), frag('matique', 50, 112)];
    const blocks = groupBlocks(groupLines(frags), frags);
    expect(blocks[0].text).toBe('auto-matique');
  });
});

// Police à chasse fixe fictive : chaque caractère mesure 0,5 × corps.
const mono: Measurer = {
  width: (t, s) => [...t].length * s.fontSize * 0.5,
  metrics: (s) => ({ ascent: s.fontSize * 0.8, descent: s.fontSize * 0.2 }),
};
const style: TextStyle = { fontFamily: 'inter', fontWeight: 400, italic: false, fontSize: 10, lineHeight: 1.5, letterSpacing: 0, color: '#000', align: 'left' };

describe('composition du texte', () => {
  it('coupe aux espaces et respecte les sauts de ligne', () => {
    expect(wrapParagraph('aaa bbb ccc', style, 40, mono)).toEqual(['aaa bbb', 'ccc']);
    const l = layoutText('un\n\ndeux', style, 200, mono);
    expect(l.lines.map((x) => x.text)).toEqual(['un', '', 'deux']);
    expect(l.height).toBe(45);
  });

  it('coupe les mots plus longs que la boîte', () => {
    expect(wrapParagraph('abcdefghij', style, 20, mono)).toEqual(['abcd', 'efgh', 'ij']);
  });

  it('aligne au centre et à droite', () => {
    const c = layoutText('ab', { ...style, align: 'center' }, 100, mono);
    expect(c.lines[0].x).toBe(45);
    const r = layoutText('ab', { ...style, align: 'right' }, 100, mono);
    expect(r.lines[0].x).toBe(90);
  });

  it('place la ligne de base comme une boîte de ligne CSS', () => {
    const l = layoutText('x', style, 100, mono);
    // (15 − (8 + 2)) / 2 + 8
    expect(l.lines[0].baseline).toBe(10.5);
  });

  it('compte l’approche dans la largeur', () => {
    const l = layoutText('abcd', { ...style, letterSpacing: 1 }, 100, mono);
    expect(l.lines[0].width).toBe(24);
  });

  it('trouve le corps qui tient dans une boîte', () => {
    const size = fitFontSize('aaaa bbbb cccc dddd', style, { w: 40, h: 15 }, mono);
    expect(size).toBeLessThan(10);
    const l = layoutText('aaaa bbbb cccc dddd', { ...style, fontSize: size }, 40, mono);
    expect(l.height).toBeLessThanOrEqual(15.01);
  });
});
