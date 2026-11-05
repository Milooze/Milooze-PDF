import fontkit from '@pdf-lib/fontkit';
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { padGlyfTable } from '../src/engine/subset';

/** Réplique Node de subsetFont (sans fetch) pour tester la chaîne HarfBuzz → fontkit → pdf-lib. */
async function hbSubset(bytes: Uint8Array, text: string): Promise<Uint8Array> {
  const { instance } = await WebAssembly.instantiate(readFileSync('node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm'), {});
  const hb = instance.exports as Record<string, (...a: number[]) => number> & { memory: WebAssembly.Memory };
  const ptr = hb.malloc(bytes.length);
  new Uint8Array(hb.memory.buffer).set(bytes, ptr);
  const blob = hb.hb_blob_create(ptr, bytes.length, 2, 0, 0);
  const face = hb.hb_face_create(blob, 0);
  hb.hb_blob_destroy(blob);
  const input = hb.hb_subset_input_create_or_fail();
  hb.hb_subset_input_set_flags(input, 1);
  const set = hb.hb_subset_input_unicode_set(input);
  for (const c of text) hb.hb_set_add(set, c.codePointAt(0)!);
  const sub = hb.hb_subset_or_fail(face, input);
  const res = hb.hb_face_reference_blob(sub);
  const off = hb.hb_blob_get_data(res, 0);
  const len = hb.hb_blob_get_length(res);
  const out = new Uint8Array(hb.memory.buffer).slice(off, off + len);
  hb.hb_blob_destroy(res);
  hb.hb_face_destroy(sub);
  hb.hb_subset_input_destroy(input);
  hb.hb_face_destroy(face);
  hb.free(ptr);
  return out;
}

const INTER_BOLD = 'node_modules/@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf';

describe('sous-ensemble de police', () => {
  it('reproduit le défaut fontkit sur un dernier glyphe vide, corrigé par padGlyfTable', async () => {
    const raw = await hbSubset(readFileSync(INTER_BOLD), 'APPROUVÉ ?');
    const broken = fontkit.create(Buffer.from(raw));
    expect(() => {
      for (let i = 0; i < broken.numGlyphs; i++) void broken.getGlyph(i).advanceWidth;
    }).toThrow();

    const fixed = fontkit.create(Buffer.from(padGlyfTable(raw)));
    for (let i = 0; i < fixed.numGlyphs; i++) expect(Number.isFinite(fixed.getGlyph(i).advanceWidth)).toBe(true);
  });

  it('produit une police incorporable par pdf-lib, nettement plus légère', async () => {
    const full = readFileSync(INTER_BOLD);
    const sub = padGlyfTable(await hbSubset(full, 'Étudiant APPROUVÉ 0123 ?'));
    expect(sub.length).toBeLessThan(full.length / 20);
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const font = await doc.embedFont(sub, { subset: false, features: { liga: false, kern: false, calt: false } });
    doc.addPage().drawText('Étudiant APPROUVÉ 0123', { x: 20, y: 400, size: 12, font });
    const bytes = await doc.save();
    expect(bytes.length).toBeGreaterThan(1000);
    expect(font.getCharacterSet()).toContain('É'.codePointAt(0));
  });
});
