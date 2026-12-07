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

  it('assemble une ligne dont les lignes de base diffèrent d’une fraction de point (mots triés dans le désordre)', () => {
    idx = 0;
    // Ligne de base qui monte légèrement vers la droite (scan, OCR) : les mots de
    // droite sont triés avant ceux de gauche.
    const frags = [frag('Compte', 50, 100.3), frag('rendu', 90, 100.1), frag('de', 125, 99.9), frag('chantier', 142, 99.8)];
    const lines = groupLines(frags);
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toBe('Compte rendu de chantier');
  });

  it('rattache un exposant à sa ligne au lieu de créer un faux saut de ligne', () => {
    idx = 0;
    // « 25 m² » : « ² » plus petit, ligne de base remontée de 3,5 pt, accolé au « m ».
    const frags = [frag('25 m', 50, 100), { ...frag('2', 70, 96.5, 6), x: 70, w: 3 }, frag('de surface', 50, 112)];
    const lines = groupLines(frags);
    expect(lines).toHaveLength(2);
    expect(lines[0].text).toBe('25 m2');
    // La ligne de base reste celle du texte principal.
    expect(lines[0].baseline).toBe(100);
    const blocks = groupBlocks(lines, frags);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].rawText).toBe('25 m2\nde surface');
  });

  it('garde dans un même bloc des lignes dont la police dominante diffère mais qui en partagent une', () => {
    idx = 0;
    // Libellé en gras (police f2) suivi d'une valeur en romain (f1), puis une ligne en romain.
    const frags = [frag('Recommended:', 50, 100, 10, 'f2'), frag('8', 115, 100, 10, 'f1'), frag('Mat. List pos. 13', 50, 112, 10, 'f1')];
    const blocks = groupBlocks(groupLines(frags), frags);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].rawText).toBe('Recommended: 8\nMat. List pos. 13');
    // Un titre dans une autre police, sans police commune, reste un bloc à part.
    idx = 0;
    const separate = [frag('Titre', 50, 100, 10, 'f2'), frag('Texte du paragraphe', 50, 112, 10, 'f1')];
    expect(groupBlocks(groupLines(separate), separate)).toHaveLength(2);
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

describe('tableaux : une cellule par bloc', () => {
  /** Nomenclature : en-têtes en gras, quantités et prix alignés à droite. */
  function bom() {
    idx = 0;
    const frags: TextFragment[] = [];
    const head = ['Rep.', 'Qté', 'Désignation', 'Prix'];
    const rows = [
      ['1', '8', 'Vis HM 8.8', '12,40'],
      ['2', '16', 'Rondelle plate', '3,10'],
      ['3', '8', 'Écrou M16', '5,75'],
      ['4', '2', 'Bride PN16', '1 248,00'],
    ];
    // Colonnes : Rep. à gauche (50), Qté à droite (bord 130), Désignation à gauche (170), Prix à droite (bord 400).
    const place = (t: string, col: number, y: number, font: string) => {
      const w = t.length * 5;
      const x = col === 0 ? 50 : col === 1 ? 130 - w : col === 2 ? 170 : 400 - w;
      frags.push(frag(t, x, y, 10, font));
    };
    head.forEach((t, c) => place(t, c, 100, 'bold'));
    rows.forEach((r, ri) => r.forEach((t, c) => place(t, c, 118 + ri * 14, 'reg')));
    return frags;
  }

  it('découpe les colonnes en cellules alignées comme la colonne', () => {
    const frags = bom();
    const blocks = groupBlocks(groupLines(frags), frags);
    // 5 rangées × 4 colonnes : chaque cellule est son propre bloc.
    expect(blocks).toHaveLength(20);
    const cell = (t: string) => blocks.find((b) => b.text === t)!;
    expect(cell('16').align).toBe('right');
    expect(cell('1 248,00').align).toBe('right');
    expect(cell('Rondelle plate').align).toBe('left');
    // En-tête posé sur une colonne alignée à droite : aligné à droite aussi.
    expect(cell('Prix').align).toBe('right');
    // Espace disponible : jusqu'aux colonnes voisines (Désignation commence à 170).
    const q = cell('16').cell!;
    expect(q.x).toBeLessThan(80);
    expect(q.x + q.w).toBeGreaterThanOrEqual(130);
    expect(q.x + q.w).toBeLessThan(170);
    const d = cell('Rondelle plate').cell!;
    expect(d.x).toBeLessThanOrEqual(170);
    expect(d.x + d.w).toBeGreaterThan(260);
  });

  it('découpe aussi les rangées que pdf.js a fusionnées par des espaces', () => {
    const frags = bom();
    // Espaces entre cellules d'une même rangée : chaque rangée devient une seule ligne.
    const bridged: TextFragment[] = [];
    const rows = new Map<number, TextFragment[]>();
    for (const f of frags) rows.set(f.baseline, [...(rows.get(f.baseline) ?? []), f]);
    for (const r of rows.values()) {
      r.sort((a, b) => a.x - b.x);
      r.forEach((f, i) => {
        bridged.push(f);
        const next = r[i + 1];
        if (next) bridged.push({ ...frag(' ', f.x + f.w, f.baseline, 10, f.fontName), w: next.x - (f.x + f.w) });
      });
    }
    const lines = groupLines(bridged);
    expect(lines).toHaveLength(5);
    const blocks = groupBlocks(lines, bridged);
    expect(blocks).toHaveLength(20);
    const cell = (t: string) => blocks.find((b) => b.text === t)!;
    expect(cell('1 248,00').align).toBe('right');
    expect(cell('Prix').align).toBe('right');
    expect(cell('Désignation').align).toBe('left');
    const d = cell('Écrou M16').cell!;
    expect(d.x + d.w).toBeGreaterThan(300);
    expect(d.x + d.w).toBeLessThan(400 - 8 * 5);
  });

  it('laisse les paragraphes à deux colonnes en paragraphes', () => {
    idx = 0;
    const frags: TextFragment[] = [];
    for (let i = 0; i < 4; i++) {
      frags.push(frag('Le texte courant de la colonne gauche', 50, 100 + i * 12));
      frags.push(frag('Et celui de la colonne de droite ici', 300, 100 + i * 12));
    }
    const blocks = groupBlocks(groupLines(frags), frags);
    expect(blocks).toHaveLength(2);
    expect(blocks.every((b) => b.lines.length === 4 && !b.cell)).toBe(true);
  });
});
