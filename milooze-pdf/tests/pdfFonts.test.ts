/**
 * Réutilisation des polices incorporées d'un PDF (« Exact Match ») :
 * extraction du programme TrueType, reconstruction d'une police chargeable
 * (cmap Unicode, OS/2, name, post), repli caractère par caractère.
 */
import fontkit from '@pdf-lib/fontkit';
import { readFileSync } from 'node:fs';
import { PDFDocument, PDFDict, PDFName } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { coverRuns, hasGlyph } from '../src/engine/fontCoverage';
import { ensureFontLoaded, getFamily, isPdfFamily, parsePdfFamilyId, registerEmbeddedFamily } from '../src/engine/fonts';
import { embeddedFamilyId, extractEmbeddedFont, parseToUnicode } from '../src/engine/pdfFonts';
import { styledSegments } from '../src/engine/richText';
import { createHbFont, shapeText } from '../src/engine/typo/harfbuzz';
import { buildSfnt, parseSfnt, readCmap, rebuildFont } from '../src/engine/typo/sfnt';
import type { TextStyle } from '../src/state/types';

const ARIMO = 'node_modules/@expo-google-fonts/arimo/400Regular/Arimo_400Regular.ttf';
const ARIMO_BOLD = 'node_modules/@expo-google-fonts/arimo/700Bold/Arimo_700Bold.ttf';
const TEXT = 'Recommended: 8 × M16';

/** PDF à la façon de Word / pdf-lib : sous-ensemble TrueType, Type0 Identity-H, ToUnicode. */
async function pdfWithSubset(): Promise<{ bytes: Uint8Array; resName: string }> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(readFileSync(ARIMO), { subset: true });
  const bold = await doc.embedFont(readFileSync(ARIMO_BOLD), { subset: true });
  const page = doc.addPage([300, 200]);
  page.drawText(TEXT, { x: 20, y: 100, size: 10, font });
  page.drawText('Actual:', { x: 20, y: 80, size: 10, font: bold });
  const bytes = await doc.save();
  return { bytes, resName: font.name };
}

async function firstFontDict(bytes: Uint8Array): Promise<{ doc: PDFDocument; dict: PDFDict; ref: string }> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(0);
  const fonts = page.node.Resources()!.lookup(PDFName.of('Font')) as PDFDict;
  for (const [, v] of fonts.entries()) {
    const dict = doc.context.lookup(v) as PDFDict;
    const base = dict.get(PDFName.of('BaseFont'))?.toString() ?? '';
    if (!/Bold/.test(base)) return { doc, dict, ref: v.toString() };
  }
  throw new Error('police introuvable');
}

describe('tables ToUnicode', () => {
  it('lit bfchar et bfrange (forme simple et tableau)', () => {
    const cmap = `
      2 beginbfchar <0003> <0020> <0024> <0041> endbfchar
      2 beginbfrange <0030> <0032> <0061> <0040> <0041> [<00E9> <00E8>] endbfrange`;
    const m = parseToUnicode(cmap);
    expect(m.get(3)).toBe(' ');
    expect(m.get(0x24)).toBe('A');
    expect([m.get(0x30), m.get(0x31), m.get(0x32)]).toEqual(['a', 'b', 'c']);
    expect([m.get(0x40), m.get(0x41)]).toEqual(['é', 'è']);
  });
});

describe('reconstruction sfnt', () => {
  it('recompose une police dépouillée (sans cmap, OS/2, name, post) en police chargeable', async () => {
    const full = new Uint8Array(readFileSync(ARIMO));
    const parsed = parseSfnt(full)!;
    const original = readCmap(parsed.tables.get('cmap'));
    for (const tag of ['cmap', 'OS/2', 'name', 'post', 'GPOS', 'GSUB', 'GDEF', 'kern']) parsed.tables.delete(tag);
    const stripped = buildSfnt(parsed.flavor, parsed.tables);
    expect(parseSfnt(stripped)!.tables.has('cmap')).toBe(false);

    // Seuls « A », « V » et « 8 » sont connus du PDF.
    const unicodeToGid = new Map<number, number>();
    for (const ch of 'AV8') unicodeToGid.set(ch.codePointAt(0)!, original.unicode.get(ch.codePointAt(0)!)!);
    const rebuilt = rebuildFont(stripped, { unicodeToGid, family: 'Test', psName: 'Test', weightClass: 400, italic: false })!;
    expect(rebuilt).not.toBeNull();
    const tables = parseSfnt(rebuilt.bytes)!.tables;
    for (const tag of ['cmap', 'OS/2', 'name', 'post', 'head', 'hhea', 'hmtx', 'maxp', 'glyf', 'loca']) expect(tables.has(tag), tag).toBe(true);
    expect(tables.has('GPOS')).toBe(false);

    const hb = await createHbFont('rebuilt-arimo', rebuilt.bytes);
    const ref = await createHbFont('full-arimo', full);
    // Mêmes glyphes et mêmes avances que la police complète, sans crénage.
    const a = shapeText(hb, 'AV8');
    const b = shapeText(ref, 'AV8', false);
    expect(a.map((g) => g.gid)).toEqual(b.map((g) => g.gid));
    expect(a.map((g) => g.nominal)).toEqual(b.map((g) => g.nominal));
    expect(a.reduce((n, g) => n + g.ax, 0)).toBe(b.reduce((n, g) => n + g.nominal, 0));
    // « Z » n'est pas dans la correspondance : absent de la police reconstruite.
    expect(hb.font.glyph('Z'.codePointAt(0)!) ?? 0).toBe(0);
  });
});

describe('police incorporée d’un PDF', () => {
  it('extrait le sous-ensemble TrueType et sa correspondance Unicode → glyphe', async () => {
    const { bytes } = await pdfWithSubset();
    const { doc, dict } = await firstFontDict(bytes);
    const font = extractEmbeddedFont(doc.context, dict)!;
    expect(font).not.toBeNull();
    expect(font.label).toBe('Arimo');
    expect(font.weight).toBe(400);
    expect(font.italic).toBe(false);
    expect(font.cff).toBe(false);
    expect(font.mapped).toBeGreaterThanOrEqual(new Set(TEXT.replace(/\s/g, '')).size);

    const hb = await createHbFont('embedded-test', font.bytes);
    const full = await createHbFont('full-arimo-2', new Uint8Array(readFileSync(ARIMO)));
    // Chaque caractère du document : même glyphe (même avance) que dans la police d'origine.
    for (const ch of new Set(TEXT)) {
      const cp = ch.codePointAt(0)!;
      const g = hb.font.glyph(cp);
      expect(g, ch).toBeTruthy();
      expect(hb.font.glyphHAdvance(g!)).toBe(full.font.glyphHAdvance(full.font.glyph(cp)!));
    }
    // Un caractère jamais utilisé n'y est pas.
    expect(hb.font.glyph('Z'.codePointAt(0)!) ?? 0).toBe(0);
  });

  it('enregistre une famille dynamique et replie les caractères absents sur la famille livrée', async () => {
    const { bytes } = await pdfWithSubset();
    const { doc, dict, ref } = await firstFontDict(bytes);
    const font = extractEmbeddedFont(doc.context, dict)!;
    const id = embeddedFamilyId('src_test', ref, 'arimo')!;
    expect(isPdfFamily(id)).toBe(true);
    expect(parsePdfFamilyId(id)).toEqual({ sourceId: 'src_test', ref: ref.replace(/\s+0\s+R$/, '-0').replace(/\s/g, ''), fallback: 'arimo' });
    registerEmbeddedFamily(id, { label: font.label, bytes: font.bytes, weight: font.weight, italic: font.italic, mono: font.mono, cff: font.cff, mapped: font.mapped });
    const fam = getFamily(id);
    expect(fam.embedded?.fallback).toBe('arimo');
    expect(fam.label).toBe('Arimo');
    await ensureFontLoaded(id, 400, false);

    const style: TextStyle = { fontFamily: id, fontWeight: 400, italic: false, fontSize: 10, lineHeight: 1.2, letterSpacing: 0, color: '#000', align: 'left' };
    expect(hasGlyph(style, 'R'.codePointAt(0)!)).toBe(true);
    expect(hasGlyph(style, 'Z'.codePointAt(0)!)).toBe(false);
    // « Z » est absent du sous-ensemble → Arimo ; « M16 » et « one » restent dans la police du PDF.
    const runs = coverRuns('M16 Zone', style, undefined)!;
    const segs = styledSegments('M16 Zone', style, runs);
    expect(segs.map((s) => [s.text, s.style.fontFamily])).toEqual([
      ['M16 ', id],
      ['Z', 'arimo'],
      ['one', id],
    ]);
  });
});
