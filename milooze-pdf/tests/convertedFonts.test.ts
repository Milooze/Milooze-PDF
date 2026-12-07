/**
 * Polices Type 1 et CFF nues (pdfLaTeX, LibreOffice, InDesign…) : la
 * conversion OpenType de pdf.js est reprise pour l'« Exact Match ».
 * Fichiers de test : tests/fixtures (voir make-cff-fixtures.py ; le Type 1
 * vient d'un export LibreOffice). Police : Inter (SIL OFL), sous-ensemble.
 */
import { readFileSync } from 'node:fs';
import { PDFDocument, PDFDict, PDFName, PDFRef } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { extractConvertedFont, extractEmbeddedFont, fontNameScore, hasEmbeddedProgram, pageUsingFont, type ConvertedProgram } from '../src/engine/pdfFonts';
import { createHbFont, shapeText } from '../src/engine/typo/harfbuzz';
import { parseSfnt } from '../src/engine/typo/sfnt';

const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
// Apostrophe exclue : droite dans les fixtures CFF, typographique dans le Type 1.
const TEXT = 'Rapport dessai : pièce NC1 contrôlée. Conclusion : conforme à la spécification.';

/** Ce que fait `pdfjsFonts.ts` dans le navigateur : instance pdf.js avec fontExtraProperties. */
async function pdfjsProgram(bytes: Uint8Array, baseFont: string): Promise<ConvertedProgram | null> {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, fontExtraProperties: true } as never).promise;
  try {
    const page = await doc.getPage(1);
    const ops = await page.getOperatorList();
    const names = new Set<string>();
    ops.fnArray.forEach((fn: number, i: number) => fn === pdfjs.OPS.setFont && names.add(ops.argsArray[i][0]));
    let best: { data: Uint8Array; toFontChar: Map<number, number>; defaultEncoding?: string[]; name: string } | null = null;
    let bestScore = 0;
    for (const n of names) {
      const font = await new Promise<{ data: Uint8Array; toFontChar: Map<number, number>; defaultEncoding?: string[]; name: string }>((res, rej) => page.commonObjs.get(n, res, rej));
      const s = fontNameScore(font.name, baseFont);
      if (font.data && s > bestScore) {
        best = font;
        bestScore = s;
      }
    }
    return best && { data: new Uint8Array(best.data), toFontChar: best.toFontChar, defaultEncoding: best.defaultEncoding };
  } finally {
    await doc.loadingTask.destroy();
  }
}

async function fontOf(file: string) {
  const bytes = new Uint8Array(readFileSync(`tests/fixtures/${file}`));
  const doc = await PDFDocument.load(bytes);
  const fonts = doc.getPage(0).node.Resources()!.lookup(PDFName.of('Font')) as PDFDict;
  const [[, ref]] = [...fonts.entries()];
  const dict = doc.context.lookup(ref) as PDFDict;
  const baseFont = (dict.get(PDFName.of('BaseFont')) as PDFName).decodeText();
  return { bytes, doc, dict, ref: ref as PDFRef, baseFont };
}

describe.each([
  ['type1.pdf', 'Type 1 (LibreOffice)', 400],
  ['type1c.pdf', 'CFF nu « Type1C »', 400],
  ['cid0c.pdf', 'CFF « CIDFontType0C » en Type0 Identity-H', 700],
])('%s — %s', (file, _label, weight) => {
  it('n’est pas lisible directement mais l’est via la conversion de pdf.js', async () => {
    const { bytes, doc, dict, ref, baseFont } = await fontOf(file);
    expect(extractEmbeddedFont(doc.context, dict)).toBeNull();
    expect(hasEmbeddedProgram(doc.context, dict)).toBe(true);
    expect(pageUsingFont(doc, ref)).toBe(0);

    const program = await pdfjsProgram(bytes, baseFont);
    expect(program).not.toBeNull();
    const font = extractConvertedFont(doc.context, dict, program!)!;
    expect(font).not.toBeNull();
    expect(font.label).toBe('Inter');
    expect(font.weight).toBe(weight);
    expect(font.cff).toBe(true);
    expect(parseSfnt(font.bytes)).not.toBeNull();

    // Chaque caractère du document a son glyphe ; HarfBuzz compose le texte sans .notdef.
    const hb = await createHbFont(`converted-${file}`, font.bytes);
    for (const ch of new Set(TEXT.replace(/\s/g, ''))) expect(hb.font.glyph(ch.codePointAt(0)!), ch).toBeTruthy();
    const shaped = shapeText(hb, 'conforme à la pièce');
    expect(shaped.every((g) => g.gid > 0)).toBe(true);
    // Avances fidèles au PDF : « o » ≈ 0,61 em dans Inter.
    const o = shaped[1];
    expect(o.ax / hb.upem).toBeGreaterThan(0.5);
    expect(o.ax / hb.upem).toBeLessThan(0.7);
    // Caractère absent du sous-ensemble : pas de glyphe (repli sur la famille livrée).
    expect(hb.font.glyph('Z'.codePointAt(0)!) ?? 0).toBe(0);
    // Ni les copies de .notdef ni la zone privée de pdf.js.
    expect(hb.font.glyph('!'.codePointAt(0)!) ?? 0).toBe(0);
    expect(hb.font.glyph(0xe000) ?? 0).toBe(0);
  });
});

describe('nom des polices', () => {
  it('rapproche le nom vu par pdf.js du BaseFont', () => {
    expect(fontNameScore('ABCDEF+Inter-Regular', 'ABCDEF+Inter-Regular')).toBe(3);
    expect(fontNameScore('Inter-Regular', 'ABCDEF+Inter-Regular')).toBe(2);
    expect(fontNameScore('GHIJKL+Inter-Bold-Identity-H', 'GHIJKL+Inter-Bold')).toBe(2);
    expect(fontNameScore('ABCDEF+Inter-Regular', 'ABCDEF+Inter-Bold')).toBe(0);
  });
});
