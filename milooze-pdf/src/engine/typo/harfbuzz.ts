/**
 * Mise en forme du texte (shaping) par HarfBuzz, partagée par l'aperçu, la
 * composition des lignes et l'export : ligatures, crénage et alternances
 * contextuelles sont calculés une seule fois, par le même moteur que les
 * navigateurs Chromium et Firefox.
 */
import type { Face, Font } from 'harfbuzzjs';

type HB = typeof import('harfbuzzjs');

let hbPromise: Promise<HB> | null = null;
let hbModule: HB | null = null;

export function loadHarfBuzz(): Promise<HB> {
  if (!hbPromise) {
    hbPromise = import('harfbuzzjs').then((m) => {
      hbModule = m;
      return m;
    });
    hbPromise.catch(() => {
      hbPromise = null;
    });
  }
  return hbPromise;
}

export interface HbFont {
  key: string;
  face: Face;
  font: Font;
  upem: number;
  bytes: Uint8Array;
  ascender: number;
  descender: number;
}

export interface ShapedGlyph {
  gid: number;
  /** Index UTF-16 du premier caractère du groupe (cluster). */
  cluster: number;
  /** Avance réelle (crénage inclus), en unités de police. */
  ax: number;
  /** Avance nominale du glyphe (table hmtx), en unités de police. */
  nominal: number;
  dx: number;
  dy: number;
}

const fonts = new Map<string, HbFont>();

/** Crée (ou reprend) la police HarfBuzz associée à une clé. */
export async function createHbFont(key: string, bytes: Uint8Array): Promise<HbFont> {
  const existing = fonts.get(key);
  if (existing) return existing;
  const hb = await loadHarfBuzz();
  const face = new hb.Face(new hb.Blob(bytes));
  const font = new hb.Font(face);
  const ext = font.hExtents();
  const f: HbFont = { key, face, font, upem: face.upem, bytes, ascender: ext.ascender, descender: ext.descender };
  fonts.set(key, f);
  return f;
}

export function getHbFont(key: string): HbFont | undefined {
  return fonts.get(key);
}

const LIGATURES_OFF = ['-liga', '-clig', '-dlig', '-calt'];

/**
 * Met en forme `text`. Sans ligatures quand une approche est appliquée, comme
 * le font Chromium et Firefox avec `letter-spacing`.
 */
export function shapeText(f: HbFont, text: string, ligatures = true): ShapedGlyph[] {
  const hb = hbModule;
  if (!hb || !text) return [];
  const buffer = new hb.Buffer();
  buffer.addText(text);
  buffer.guessSegmentProperties();
  const features = ligatures ? [] : LIGATURES_OFF.map((t) => hb.Feature.fromString(t)!).filter(Boolean);
  hb.shape(f.font, buffer, features);
  return buffer.getGlyphInfosAndPositions().map((g) => ({
    gid: g.codepoint,
    cluster: g.cluster,
    ax: g.xAdvance ?? 0,
    nominal: f.font.glyphHAdvance(g.codepoint),
    dx: g.xOffset ?? 0,
    dy: g.yOffset ?? 0,
  }));
}

/** Largeur (unités de police) d'un texte mis en forme. */
export function shapedWidth(glyphs: ShapedGlyph[]): number {
  let w = 0;
  for (const g of glyphs) w += g.ax;
  return w;
}

/** Remplace les caractères absents de la police par « ? » (jamais de .notdef). */
export function coverText(f: HbFont, text: string): { text: string; missing: string[] } {
  let out = '';
  const missing: string[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp < 32 && cp !== 9) continue;
    if (cp === 9) {
      out += ' ';
      continue;
    }
    if (f.font.glyph(cp) === undefined || f.font.glyph(cp) === 0) {
      missing.push(ch);
      out += '?';
    } else out += ch;
  }
  return { text: out, missing };
}
