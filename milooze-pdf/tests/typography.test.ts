import fontkit from '@pdf-lib/fontkit';
import { readFileSync } from 'node:fs';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { beforeAll, describe, expect, it } from 'vitest';
import { setSubsetWasmLoader, subsetFont } from '../src/engine/subset';
import { coverText, createHbFont, shapeText, shapedWidth, type HbFont } from '../src/engine/typo/harfbuzz';
import { PdfTextWriter, type FontSpec } from '../src/export/fontWriter';

const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

const SERIF = 'node_modules/@expo-google-fonts/source-serif-4/400Regular/SourceSerif4_400Regular.ttf';
const CARLITO = 'node_modules/@expo-google-fonts/carlito/400Regular/Carlito_400Regular.ttf';

let serif: HbFont;
let carlito: HbFont;

beforeAll(async () => {
  setSubsetWasmLoader(async () => readFileSync('node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm'));
  serif = await createHbFont('test-serif', new Uint8Array(readFileSync(SERIF)));
  carlito = await createHbFont('test-carlito', new Uint8Array(readFileSync(CARLITO)));
});

const spec = (hb: HbFont, psName: string): FontSpec => ({ key: hb.key, hb, psName, serif: true, mono: false, italic: false });

async function extract(bytes: Uint8Array): Promise<{ str: string; width: number; x: number }[]> {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false } as never).promise;
  const page = await doc.getPage(1);
  const tc = await page.getTextContent();
  const out = (tc.items as { str: string; width: number; transform: number[] }[])
    .filter((i) => 'str' in i && i.str)
    .map((i) => ({ str: i.str, width: i.width, x: i.transform[4] }));
  await doc.loadingTask.destroy();
  return out;
}

describe('mise en forme HarfBuzz', () => {
  it('forme les ligatures et les désactive avec une approche', () => {
    const withLig = shapeText(serif, 'office');
    const without = shapeText(serif, 'office', false);
    expect(without).toHaveLength(6);
    expect(withLig.length).toBeLessThan(6);
    // Les groupes restent ordonnés et couvrent tout le mot.
    expect(withLig[0].cluster).toBe(0);
    expect(withLig.at(-1)!.cluster).toBeLessThan(6);
  });

  it('applique le crénage (avance réelle ≠ avance nominale)', () => {
    const glyphs = shapeText(carlito, 'AVATAR');
    expect(glyphs.some((g) => g.ax !== g.nominal)).toBe(true);
    expect(shapedWidth(glyphs)).toBeLessThan(glyphs.reduce((n, g) => n + g.nominal, 0));
  });

  it('remplace les caractères absents par « ? » au lieu de .notdef', () => {
    const { text, missing } = coverText(serif, 'a\u{1F600}b\tc');
    expect(text).toBe('a?b c');
    expect(missing).toEqual(['\u{1F600}']);
  });
});

describe('sous-ensemble à identifiants conservés', () => {
  it('garde les glyphes demandés à leur identifiant d’origine et reste lisible par fontkit', async () => {
    const gids = shapeText(serif, 'office Ærø').map((g) => g.gid);
    const out = await subsetFont(serif.bytes, new Set([...'office Ærø'].map((c) => c.codePointAt(0)!)), { glyphs: gids, retainGids: true });
    expect(out.length).toBeLessThan(serif.bytes.length / 2);
    const full = fontkit.create(Buffer.from(serif.bytes));
    const sub = fontkit.create(Buffer.from(out));
    for (const gid of gids) {
      expect(sub.getGlyph(gid).advanceWidth).toBe(full.getGlyph(gid).advanceWidth);
      const commands = (f: typeof sub) => (f.getGlyph(gid).path as unknown as { commands: unknown[] }).commands.length;
      expect(commands(sub)).toBe(commands(full));
    }
    for (let i = 0; i < sub.numGlyphs; i++) void sub.getGlyph(i).advanceWidth;
  });
});

describe('écriture PDF (Type0 / Identity-H)', () => {
  it('conserve ligatures et crénage, et restitue le texte exact à l’extraction', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 200]);
    const writer = new PdfTextWriter(doc);
    const s = spec(serif, 'SourceSerif4-Regular');
    const c = { ...spec(carlito, 'Carlito'), serif: false };
    const lines = ['Le bureau officiel affine', 'AVATAR — « Été » œuvre'];
    writer.prepare(s, lines[0]);
    writer.prepare(c, lines[1]);
    writer.prepare(c, 'espacé', 1.5);
    const { fallbacks } = await writer.embedAll();
    expect(fallbacks).toEqual([]);
    writer.show(page, s, lines[0], { x: 20, y: 150, size: 14 });
    writer.show(page, c, lines[1], { x: 20, y: 110, size: 14, color: [0.2, 0.3, 0.9], opacity: 0.5 });
    writer.show(page, c, 'espacé', { x: 20, y: 70, size: 14, letterSpacing: 1.5 });
    const bytes = await doc.save();

    const items = await extract(bytes);
    expect(items.slice(0, 2).map((i) => i.str)).toEqual(lines);
    // pdf.js insère des espaces quand l'approche dépasse 10 % du corps : le texte reste intact.
    expect(items[2].str.replace(/ /g, '')).toBe('espacé');
    // Largeur extraite = largeur calculée par HarfBuzz (crénage compris).
    expect(items[1].width).toBeCloseTo(writer.widthOf(c, lines[1], 14), 1);
    // pdf.js ne compte pas l'approche qui suit le dernier glyphe.
    expect(items[2].width).toBeCloseTo(writer.widthOf(c, 'espacé', 14, 1.5) - 1.5, 1);

    // Le programme de police incorporé est complet et valide.
    const reloaded = await PDFDocument.load(bytes);
    const fonts = reloaded.getPage(0).node.Resources()!.lookup(PDFName.of('Font'), PDFDict);
    for (const [, ref] of fonts.entries()) {
      const type0 = reloaded.context.lookup(ref, PDFDict);
      expect(type0.get(PDFName.of('Encoding'))?.toString()).toBe('/Identity-H');
      const cid = reloaded.context.lookup(type0.lookup(PDFName.of('DescendantFonts'), PDFArray).get(0), PDFDict);
      const desc = cid.lookup(PDFName.of('FontDescriptor'), PDFDict);
      const file = desc.lookup(PDFName.of('FontFile2')) as PDFRawStream;
      const program = decodePDFRawStream(file).decode();
      const font = fontkit.create(Buffer.from(program));
      for (let i = 0; i < font.numGlyphs; i++) void font.getGlyph(i).advanceWidth;
    }
  });

  it('écrit un texte pivoté et invisible sans perte', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 300]);
    const writer = new PdfTextWriter(doc);
    const s = spec(serif, 'SourceSerif4-Regular');
    writer.prepare(s, 'Confidentiel');
    writer.prepare(s, 'couche OCR');
    await writer.embedAll();
    writer.show(page, s, 'Confidentiel', { x: 50, y: 50, size: 30, rotate: 45, opacity: 0.2 });
    writer.show(page, s, 'couche OCR', { x: 10, y: 10, size: 9, invisible: true });
    const items = await extract(await doc.save());
    expect(items.map((i) => i.str).sort()).toEqual(['Confidentiel', 'couche OCR']);
  });
});
