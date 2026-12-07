/**
 * Copier-coller : texte riche (segments conservés d'un bloc à l'autre),
 * HTML stylé pour les autres applications, insertion dans un texte existant.
 */
import { describe, expect, it } from 'vitest';
import { clipFromHtml, clipToHtml, clipToText, richToHtml, type TextClip } from '../src/engine/clipboard';
import { remapRuns, sliceRuns, spliceRich, styledSegments } from '../src/engine/richText';
import type { TextRun, TextStyle } from '../src/state/types';

const base: TextStyle = { fontFamily: 'arimo', fontWeight: 400, italic: false, fontSize: 5.6, lineHeight: 1.24, letterSpacing: 0, color: '#0D4099', align: 'left' };
const text = 'Recommended: 8\nActual: 8 x';
const runs: TextRun[] = [
  { length: 12, fontWeight: 700, fontScale: 1.107 },
  { length: 3, fontScale: 1.107 },
  { length: 7, color: '#CC0000', fontWeight: 700 },
  { length: 4, color: '#CC0000' },
];

describe('copie d’une sélection', () => {
  it('découpe les segments de la sélection', () => {
    // « ded: 8\nActual: » : fin du gras bleu, ligne 2 en rouge gras.
    const part = sliceRuns(text, runs, 'Recommen'.length, 'Recommended: 8\nActual:'.length)!;
    expect(part).toEqual([{ length: 4, fontWeight: 700, fontScale: 1.107 }, { length: 3, fontScale: 1.107 }, { length: 7, color: '#CC0000', fontWeight: 700 }]);
  });

  it('produit un HTML stylé et le relit (JSON porté par l’attribut data-milooze)', () => {
    const clip: TextClip = { kind: 'text', text: 'Actual: 8', base, runs: [{ length: 7, color: '#CC0000', fontWeight: 700 }, { length: 2, color: '#CC0000' }] };
    const html = clipToHtml(clip);
    expect(html).toContain('font-weight:700');
    expect(html).toContain('color:#CC0000');
    expect(html).toContain("font-family:'Arimo',sans-serif");
    expect(clipToText(clip)).toBe('Actual: 8');
    expect(clipFromHtml(html)).toEqual(clip);
    // Sauts de ligne en <br>, caractères HTML échappés.
    expect(richToHtml('a<b\nc', base)).toBe(`<span style="font-family:'Arimo',sans-serif;font-size:5.6pt;font-weight:400;font-style:normal;color:#0D4099">a&lt;b<br>c</span>`);
  });
});

describe('collage dans un texte existant', () => {
  it('insère un texte riche en ré-exprimant ses styles par rapport au bloc de destination', () => {
    const source: TextStyle = { ...base, fontSize: 10, color: '#000000' };
    const clip: TextClip = { kind: 'text', text: 'NEW', base: source, runs: [{ length: 1, color: '#00AA00' }, { length: 2, fontWeight: 700 }] };
    // Collé à la place de « 8 » de la ligne Actual (rouge).
    const at = text.indexOf('8 x');
    const next = spliceRich(text, runs, base, at, at + 1, { text: clip.text, runs: clip.runs, base: clip.base });
    expect(next.text).toBe('Recommended: 8\nActual: NEW x');
    const segs = styledSegments(next.text, base, next.runs);
    const styleOf = (needle: string) => segs.find((s) => s.text.includes(needle))!.style;
    // « N » : vert, corps 10 pt (source) ; « EW » : noir gras 10 pt ; « x » garde le rouge.
    expect(styleOf('N')).toMatchObject({ color: '#00AA00', fontWeight: 400 });
    expect(styleOf('N').fontSize).toBeCloseTo(10, 2);
    expect(styleOf('EW')).toMatchObject({ color: '#000000', fontWeight: 700 });
    expect(styleOf(' x')).toMatchObject({ color: '#CC0000', fontWeight: 400 });
  });

  it('un texte brut collé prend le style du caractère visible qui précède', () => {
    const at = text.indexOf(' 8 x') + 1;
    const next = spliceRich(text, runs, base, at, at, { text: 'vis ' });
    expect(next.text).toBe('Recommended: 8\nActual: vis 8 x');
    const segs = styledSegments(next.text, base, next.runs);
    // Après « Actual: » (gras rouge) : l'insertion est en gras rouge.
    expect(segs.find((s) => s.text.includes('vis'))!.style).toMatchObject({ color: '#CC0000', fontWeight: 700 });
  });

  it('retire une sélection (couper) sans perdre les segments voisins', () => {
    const next = spliceRich(text, runs, base, 0, 'Recommended: 8\n'.length, { text: '' });
    expect(next.text).toBe('Actual: 8 x');
    expect(next.runs).toEqual([{ length: 7, color: '#CC0000', fontWeight: 700 }, { length: 4, color: '#CC0000' }]);
  });

  it('une saisie après un blanc à approche propre n’hérite pas de cette approche', () => {
    const t = 'Mat. List';
    const r: TextRun[] = [{ length: 4 }, { length: 1, letterSpacing: 1.8 }, { length: 4 }];
    const next = remapRuns(t, 'Mat. New List', r)!;
    const segs = styledSegments('Mat. New List', base, next);
    expect(segs.find((s) => s.text.includes('New'))!.style.letterSpacing).toBe(0);
    // L'espace élargie garde son approche.
    expect(segs.find((s) => s.text === ' ')!.style.letterSpacing).toBe(1.8);
  });
});
