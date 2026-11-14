/**
 * Non-régression : édition d'un bloc existant strictement identique à
 * l'original (couleurs exactes, police, graisses, corps, approche, sauts de ligne).
 * Cas réel : encadré « 02 » des plans NC1 (Recommended / Actual / Mat. List / Std).
 */
import { readFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { eraseInContent, type TextProbe } from '../src/engine/content/eraser';
import { guessFontFromPdfName } from '../src/engine/fonts';
import { readPageContent } from '../src/engine/content/pageContent';
import { normalizeRuns, remapRuns, styledSegments, clearRunAttr } from '../src/engine/richText';
import { groupBlocks, groupLines, type TextFragment } from '../src/engine/text';
import { layoutText, type Measurer } from '../src/engine/textLayout';
import { assembleRichBlock, colorsForFragment, fitLineHeight, spacingCorrection, type CharStyle, type StyledFragment } from '../src/engine/textStyles';
import { createHbFont, shapeText, shapedWidth } from '../src/engine/typo/harfbuzz';
import { setElementText } from '../src/state/textOps';
import type { TextRun, TextStyle } from '../src/state/types';

const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

const BLUE = '#0D4099'; // 0.05 0.25 0.6
const RED = '#CC0000'; // 0.8 0 0

/** Mesureur déterministe : 0,5 em par caractère (0,55 en gras), jambages 0,8 / 0,2. */
const measurer: Measurer = {
  width: (text, style) => [...text].length * style.fontSize * (style.fontWeight >= 700 ? 0.55 : 0.5),
  metrics: (style) => ({ ascent: style.fontSize * 0.8, descent: style.fontSize * 0.2 }),
};

const base: TextStyle = {
  fontFamily: 'arimo',
  fontWeight: 400,
  italic: false,
  fontSize: 5.6,
  lineHeight: 1.24,
  letterSpacing: 0,
  color: BLUE,
  align: 'left',
};

/** L'encadré tel que le dessine le PDF d'origine (positions en points, y vers le haut). */
const CALLOUT = [
  { y: 253.936, parts: [{ x: 563.64, t: 'Recommended:', bold: true, size: 6.2, c: [0.05, 0.25, 0.6] }, { x: 610.1462, t: ' 8 × M16×70/75 8.8-A2F', bold: false, size: 6.2, c: [0.05, 0.25, 0.6] }] },
  { y: 246.336, parts: [{ x: 563.64, t: 'Actual:', bold: true, size: 6.2, c: [0.8, 0, 0] }, { x: 584.6518, t: ' 8 × M16×75 in 8.8', bold: false, size: 6.2, c: [0.8, 0, 0] }] },
  { y: 239.228, parts: [{ x: 563.64, t: 'Mat. List pos. 13 + 15 (p.1292 + p.1293)', bold: false, size: 5.6, c: [0.05, 0.25, 0.6] }] },
  { y: 232.328, parts: [{ x: 563.64, t: 'Std: DIN EN 24014 · ISO 4032 · EN ISO 7089', bold: false, size: 5.6, c: [0.05, 0.25, 0.6] }] },
];

async function calloutPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([841.92, 595.32]);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  // Un tracé noir autour, comme sur le plan (ne doit pas teinter le texte).
  page.drawRectangle({ x: 550, y: 225, width: 140, height: 38, borderColor: rgb(0.05, 0.25, 0.6), borderWidth: 0.8 });
  for (const line of CALLOUT) {
    for (const p of line.parts) {
      page.drawText(p.t, {
        x: p.x,
        y: line.y,
        size: p.size,
        font: p.bold ? bold : regular,
        color: rgb(p.c[0], p.c[1], p.c[2]),
      });
    }
  }
  return doc.save();
}

describe('texte riche : segments et saisie', () => {
  const text = 'Recommended: 8\nActual: 8 x';
  const runs: TextRun[] = [
    { length: 12, fontWeight: 700 },
    { length: 3 },
    { length: 7, color: RED, fontWeight: 700 },
    { length: 4, color: RED },
  ];

  it('découpe le texte en segments aux styles résolus', () => {
    const segs = styledSegments(text, base, runs);
    expect(segs.map((s) => [s.text, s.style.color, s.style.fontWeight])).toEqual([
      ['Recommended:', BLUE, 700],
      [' 8\n', BLUE, 400],
      ['Actual:', RED, 700],
      [' 8 x', RED, 400],
    ]);
  });

  it('garde la couleur et le saut de ligne quand on tape au milieu d’un segment', () => {
    const next = remapRuns(text, 'Recommended: 8\nActual: 12 x', runs)!;
    const segs = styledSegments('Recommended: 8\nActual: 12 x', base, next);
    expect(segs.find((s) => s.text.includes('12'))?.style.color).toBe(RED);
    expect(segs.map((s) => s.text).join('')).toContain('\n');
  });

  it('applique le style du caractère précédent à une insertion en fin de segment', () => {
    const next = remapRuns(text, 'Recommended: 8 vis\nActual: 8 x', runs)!;
    const segs = styledSegments('Recommended: 8 vis\nActual: 8 x', base, next);
    expect(segs[1]).toMatchObject({ text: ' 8 vis\n', style: { color: BLUE, fontWeight: 400 } });
  });

  it('retire un attribut appliqué à tout le bloc et fusionne les segments', () => {
    expect(clearRunAttr(runs, 'color')).toEqual([{ length: 12, fontWeight: 700 }, { length: 3 }, { length: 7, fontWeight: 700 }, { length: 4 }]);
    expect(normalizeRuns([{ length: 3 }, { length: 2 }])).toBeUndefined();
  });

  it('remplace le texte d’un élément sans perdre ses styles (setElementText)', () => {
    const el = { text, runs, style: base, rect: { x: 0, y: 0, w: 200, h: 10 } };
    setElementText(el, 'Recommended: 8\nActual: 9 x');
    expect(el.text.split('\n')).toHaveLength(2);
    const red = styledSegments(el.text, base, el.runs).filter((s) => s.style.color === RED);
    expect(red.map((s) => s.text).join('')).toBe('Actual: 9 x');
  });
});

describe('blancs et exposants d’origine', () => {
  const st = (over: Partial<CharStyle> = {}): CharStyle => ({ color: BLUE, fontWeight: 400, italic: false, fontFamily: 'arimo', size: 10, letterSpacing: 0, ...over });

  it('garde la largeur réelle du blanc entre deux fragments (approche propre à l’espace)', () => {
    const lines: StyledFragment[][] = [
      [
        { str: 'Mat.', x: 0, w: 20, size: 10, styles: [{ start: 0, end: 4, style: st() }] },
        // Blanc de 6 pt alors que l'espace mesure 2,78 pt : approche de 3,22 pt sur l'espace.
        { str: 'List', x: 26, w: 20, size: 10, styles: [{ start: 0, end: 4, style: st() }], spaceBefore: 3.22 },
      ],
    ];
    const rich = assembleRichBlock(lines);
    expect(rich.text).toBe('Mat. List');
    expect(rich.runs).toEqual([{ length: 4 }, { length: 1, letterSpacing: 3.22 }, { length: 4 }]);
    // Mesureur : l'espace élargie compte 2,78 + 3,22 = 6 pt.
    const spaceMeasurer: Measurer = { width: (t, s) => [...t].map((c) => (c === ' ' ? 0.278 : 0.5)).reduce((a, b) => a + b, 0) * s.fontSize, metrics: measurer.metrics };
    const layout = layoutText(rich.text, { ...base, fontSize: 10 }, 1e6, spaceMeasurer, rich.runs);
    expect(layout.lines[0].width).toBeCloseTo(20 + 6 + 20, 3);
  });

  it('exprime un exposant par un décalage de ligne de base relatif au corps', () => {
    const lines: StyledFragment[][] = [
      [
        { str: '25 m', x: 0, w: 20, size: 10, styles: [{ start: 0, end: 4, style: st() }] },
        { str: '2', x: 20, w: 3, size: 6, styles: [{ start: 0, end: 1, style: st({ size: 6, rise: 3.5 }) }] },
      ],
    ];
    const rich = assembleRichBlock(lines);
    expect(rich.text).toBe('25 m2');
    expect(rich.runs).toEqual([{ length: 4 }, { length: 1, fontScale: 0.6, rise: 0.35 }]);
    const layout = layoutText(rich.text, { ...base, fontSize: 10, lineHeight: 1.2 }, 1e6, measurer, rich.runs);
    const sup = layout.lines[0].spans!.find((s) => s.text === '2')!;
    expect(sup.rise).toBeCloseTo(3.5, 3);
    // L'exposant tient dans la boîte de ligne (12 pt) : la ligne ne bouge pas…
    expect(layout.lines[0].height).toBeCloseTo(12, 3);
    // … mais un exposant qui dépasse l'agrandit (ligne de base principale préservée).
    const tall = layoutText(rich.text, { ...base, fontSize: 10, lineHeight: 1.2 }, 1e6, measurer, [{ length: 4 }, { length: 1, fontScale: 0.6, rise: 0.6 }]);
    expect(tall.lines[0].height).toBeGreaterThan(12);
    expect(tall.lines[0].baseline).toBeGreaterThan(layout.lines[0].baseline);
  });
});

describe('mise en page du texte riche', () => {
  it('respecte chaque saut de ligne et le corps de chaque segment', () => {
    const runs: TextRun[] = [{ length: 12, fontWeight: 700, fontScale: 6.2 / 5.6 }, { length: 10 }];
    const layout = layoutText('Recommended:\nMat. List', base, 1000, measurer, runs);
    expect(layout.lines.map((l) => l.text)).toEqual(['Recommended:', 'Mat. List']);
    // Ligne 1 au corps 6,2 (gras), ligne 2 au corps 5,6.
    expect(layout.lines[0].height).toBeCloseTo(6.2 * 1.24, 3);
    expect(layout.lines[1].height).toBeCloseTo(5.6 * 1.24, 3);
    expect(layout.lines[0].spans![0].style.fontWeight).toBe(700);
    expect(layout.lines[0].width).toBeCloseTo(12 * 6.2 * 0.55, 3);
  });

  it('retrouve les lignes de base du PDF avec l’interlignage ajusté', () => {
    const baselines = CALLOUT.map((l) => 595.32 - l.y);
    const sizes = [6.2, 6.2, 5.6, 5.6];
    const f = fitLineHeight(baselines, sizes, 0.8, 0.2);
    const style = { ...base, lineHeight: f };
    const runs: TextRun[] = [{ length: 'AAAA\nBBBB\n'.length, fontScale: 6.2 / 5.6 }, { length: 9 }];
    const layout = layoutText('AAAA\nBBBB\nCCCC\nDDDD', style, 1000, measurer, runs);
    const first = baselines[0] - layout.lines[0].baseline;
    layout.lines.forEach((l, i) => expect(Math.abs(first + l.baseline - baselines[i])).toBeLessThan(0.3));
  });
});

/** Fragments (pdf.js) et opérations du flux (couleur, police) de l'encadré. */
async function extractCallout() {
  const bytes = await calloutPdf();
  const pdf = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false } as never).promise;
  const page = await pdf.getPage(1);
  const vp = page.getViewport({ scale: 1 });
  const tc = await page.getTextContent();
  const frags: TextFragment[] = [];
  (tc.items as { str: string; transform: number[]; width: number; fontName: string }[]).forEach((it, i) => {
    if (!it.str) return;
    const size = Math.hypot(it.transform[2], it.transform[3]);
    const baseline = vp.height - it.transform[5];
    frags.push({ index: i, str: it.str, x: it.transform[4], top: baseline - size * 0.8, w: it.width, h: size, baseline, size, fontName: it.fontName, genericFamily: 'sans-serif' });
  });
  await pdf.loadingTask.destroy();

  const doc = await PDFDocument.load(bytes);
  const p = doc.getPage(0);
  const probes: TextProbe[] = [];
  eraseInContent(readPageContent(p), { ctx: doc.context, resources: p.node.Resources(), targets: [], registerForm: () => '', onText: (r) => probes.push(r) });
  const block = groupBlocks(groupLines(frags), frags).find((b) => b.text.startsWith('Recommended'))!;
  const byIndex = new Map(frags.map((f) => [f.index, f]));
  const lines = block.lines.map((l) => l.fragments.map((i) => byIndex.get(i)!).sort((a, b) => a.x - b.x));
  return { frags, probes, block, lines };
}

const PAGE = { rotate: 0 as const, view: [0, 0, 841.92, 595.32] as [number, number, number, number] };

/** Style de chaque caractère d'après le flux (couleur, police) et l'approche donnée. */
function styleLines(lines: TextFragment[][], probes: TextProbe[], spacing: (f: TextFragment, st: TextStyle) => number = () => 0): StyledFragment[][] {
  return lines.map((frags) =>
    frags.map((f) => ({
      str: f.str,
      x: f.x,
      w: f.w,
      size: f.size,
      styles: colorsForFragment(f, probes, PAGE).map((r) => {
        // Police devinée d'après le nom lu dans le flux : Helvetica → Arimo (métriques d'Arial).
        const g = guessFontFromPdfName(r.font);
        expect(g).toMatchObject({ family: 'arimo', matchedByName: true });
        const size = Math.round(f.size * 100) / 100;
        const st: TextStyle = { ...base, fontFamily: g.family, fontWeight: g.weight, italic: g.italic, fontSize: size };
        const style: CharStyle = { color: r.color!, fontWeight: g.weight, italic: g.italic, fontFamily: g.family, size, letterSpacing: spacing(f, st) };
        return { start: r.start, end: r.end, style };
      }),
    })),
  );
}

describe('bloc « 02 » du PDF : couleurs, polices, lignes et approche conservées', () => {
  it('lit les couleurs et les polices dans le flux et assemble le bloc à l’identique', async () => {
    const { probes, block, lines } = await extractCallout();
    expect(new Set(probes.map((r) => r.color))).toEqual(new Set([BLUE, RED]));
    // Nom réel des polices (pdf.js ne le transmet plus au thread principal).
    expect(new Set(probes.map((r) => r.font))).toEqual(new Set(['Helvetica', 'Helvetica-Bold']));
    expect(block.lines).toHaveLength(4);
    expect(block.rawText.split('\n')).toHaveLength(4);

    const rich = assembleRichBlock(styleLines(lines, probes));
    // Quatre lignes, comme dans le PDF.
    expect(rich.text.split('\n')).toEqual(CALLOUT.map((l) => l.parts.map((p) => p.t).join('')));
    // Style de base : bleu, normal, 5,6 pt (le plus fréquent), Arimo.
    expect(rich.base).toMatchObject({ color: BLUE, fontWeight: 400, size: 5.6, fontFamily: 'arimo' });
    const segs = styledSegments(rich.text, { ...base, fontSize: rich.base.size, color: rich.base.color }, rich.runs);
    const styleOf = (needle: string) => segs.find((s) => s.text.includes(needle))!.style;
    expect(styleOf('Recommended:')).toMatchObject({ color: BLUE, fontWeight: 700 });
    expect(styleOf('Recommended:').fontSize).toBeCloseTo(6.2, 2);
    expect(styleOf('Actual:')).toMatchObject({ color: RED, fontWeight: 700 });
    expect(styleOf('in 8.8')).toMatchObject({ color: RED, fontWeight: 400 });
    expect(styleOf('Mat. List')).toMatchObject({ color: BLUE, fontWeight: 400, fontSize: 5.6 });
    expect(rich.lineSizes).toEqual([6.2, 6.2, 5.6, 5.6]);
  });

  it('redonne à chaque ligne sa largeur exacte (approche par segment)', async () => {
    const hb = {
      400: await createHbFont('arimo-400', new Uint8Array(readFileSync('node_modules/@expo-google-fonts/arimo/400Regular/Arimo_400Regular.ttf'))),
      700: await createHbFont('arimo-700', new Uint8Array(readFileSync('node_modules/@expo-google-fonts/arimo/700Bold/Arimo_700Bold.ttf'))),
    };
    const arimo: Measurer = {
      width: (t, st) => {
        const font = hb[st.fontWeight >= 700 ? 700 : 400];
        return (shapedWidth(shapeText(font, t, st.letterSpacing === 0)) / font.upem) * st.fontSize;
      },
      metrics: (st) => ({ ascent: st.fontSize * 0.905, descent: st.fontSize * 0.212 }),
    };
    const { probes, lines } = await extractCallout();
    // Sans correction, « · » (278 dans Helvetica, 333 dans Arimo) allonge la ligne « Std ».
    const spacing = (f: TextFragment, st: TextStyle) => spacingCorrection(f.w, arimo.width(f.str, st), [...f.str].length, f.size);
    const std = lines[3][0];
    const stdStyle = { ...base, fontSize: 5.6 };
    expect(arimo.width(std.str, stdStyle) - std.w).toBeGreaterThan(0.5);
    expect(spacing(std, stdStyle)).toBeLessThan(0);

    for (const [fix, tol] of [[false, 0.5], [true, 0.12]] as const) {
      const rich = assembleRichBlock(styleLines(lines, probes, fix ? spacing : undefined));
      const style: TextStyle = { ...base, fontSize: rich.base.size, color: rich.base.color, letterSpacing: rich.base.letterSpacing ?? 0 };
      const layout = layoutText(rich.text, style, 1e6, arimo, rich.runs);
      const errors = layout.lines.map((l, i) => {
        const last = lines[i][lines[i].length - 1];
        return Math.abs(l.width - (last.x + last.w - lines[i][0].x));
      });
      if (fix) errors.forEach((e) => expect(e).toBeLessThan(tol));
      else expect(Math.max(...errors)).toBeGreaterThan(tol);
    }
  });
});
