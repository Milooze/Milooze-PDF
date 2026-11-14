/**
 * Métriques des polices référencées par un flux de contenu : découpage des
 * chaînes en codes et largeur de chaque glyphe. Indispensable pour connaître
 * la position exacte de chaque glyphe affiché, donc pour l'effacer sans
 * décaler le texte qui le suit.
 */
import { Encodings, Font as StandardFont } from '@pdf-lib/standard-fonts';
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef, PDFStream, type PDFContext, type PDFObject } from 'pdf-lib';

export interface FontMetrics {
  name: string;
  /** Référence de l'objet police (« 12 0 R »), '' si le dictionnaire est direct. */
  ref: string;
  /** Faux si l'encodage ou les largeurs ne peuvent pas être déterminés. */
  supported: boolean;
  bytesPerCode: 1 | 2;
  /** Largeur du glyphe en unités de texte pour un corps de 1 (NaN si inconnue). */
  width(code: number): number;
  /** L'espacement des mots (Tw) s'applique-t-il à ce code ? */
  isWordSpace(code: number): boolean;
  ascent: number;
  descent: number;
}

function lookup(ctx: PDFContext, obj: PDFObject | undefined): PDFObject | undefined {
  return obj instanceof PDFRef ? ctx.lookup(obj) : obj;
}

function asDict(ctx: PDFContext, obj: PDFObject | undefined): PDFDict | undefined {
  const o = lookup(ctx, obj);
  if (o instanceof PDFDict) return o;
  if (o instanceof PDFStream) return o.dict;
  return undefined;
}

function asNumber(ctx: PDFContext, obj: PDFObject | undefined): number | undefined {
  const o = lookup(ctx, obj);
  return o instanceof PDFNumber ? o.asNumber() : undefined;
}

function nameOf(ctx: PDFContext, obj: PDFObject | undefined): string | undefined {
  const o = lookup(ctx, obj);
  return o instanceof PDFName ? o.decodeText() : undefined;
}

/* ------------------------------------------------------------------ */
/* Encodages simples                                                   */
/* ------------------------------------------------------------------ */

let winAnsiNames: string[] | null = null;
function winAnsi(): string[] {
  if (winAnsiNames) return winAnsiNames;
  const names = new Array<string>(256).fill('');
  const mappings = (Encodings.WinAnsi as unknown as { unicodeMappings: Record<number, [number, string]> }).unicodeMappings;
  for (const [code, name] of Object.values(mappings)) names[code] = name;
  winAnsiNames = names;
  return names;
}

function baseEncoding(name: string | undefined, standard: string | null): string[] {
  if (standard === 'Symbol' || standard === 'ZapfDingbats') {
    const enc = (Encodings as unknown as Record<string, { unicodeMappings: Record<number, [number, string]> }>)[standard];
    const names = new Array<string>(256).fill('');
    for (const [code, n] of Object.values(enc.unicodeMappings)) names[code] = n;
    return names;
  }
  const win = winAnsi();
  if (name === 'WinAnsiEncoding' || name === undefined) {
    if (name === undefined && standard) {
      // StandardEncoding implicite : identique à WinAnsi pour l'ASCII, sauf les guillemets.
      const std = win.map((n, c) => (c >= 32 && c <= 126 ? n : ''));
      std[39] = 'quoteright';
      std[96] = 'quoteleft';
      return std;
    }
    return win;
  }
  if (name === 'StandardEncoding') {
    const std = win.map((n, c) => (c >= 32 && c <= 126 ? n : ''));
    std[39] = 'quoteright';
    std[96] = 'quoteleft';
    return std;
  }
  if (name === 'MacRomanEncoding' || name === 'PDFDocEncoding') return win.map((n, c) => (c >= 32 && c <= 126 ? n : ''));
  return win;
}

/** Nom de police standard (14 polices de base) correspondant à BaseFont, s'il y en a un. */
export function standardFontName(baseFont: string): string | null {
  const name = baseFont.replace(/^[A-Z]{6}\+/, '');
  const lower = name.toLowerCase().replace(/[\s_]/g, '');
  const bold = /bold|black|heavy/.test(lower);
  const italic = /italic|oblique/.test(lower);
  if (/^(helvetica|arial|liberationsans|arimo)/.test(lower)) {
    return `Helvetica${bold && italic ? '-BoldOblique' : bold ? '-Bold' : italic ? '-Oblique' : ''}`;
  }
  if (/^(times|timesnewroman|liberationserif|tinos)/.test(lower)) {
    return bold && italic ? 'Times-BoldItalic' : bold ? 'Times-Bold' : italic ? 'Times-Italic' : 'Times-Roman';
  }
  if (/^(courier|couriernew|liberationmono|cousine)/.test(lower)) {
    return `Courier${bold && italic ? '-BoldOblique' : bold ? '-Bold' : italic ? '-Oblique' : ''}`;
  }
  if (/^symbol/.test(lower)) return 'Symbol';
  if (/^zapfdingbats/.test(lower)) return 'ZapfDingbats';
  return null;
}

const standardCache = new Map<string, StandardFont>();
function loadStandard(name: string): StandardFont {
  let f = standardCache.get(name);
  if (!f) {
    f = StandardFont.load(name as Parameters<typeof StandardFont.load>[0]);
    standardCache.set(name, f);
  }
  return f;
}

/* ------------------------------------------------------------------ */
/* Construction                                                        */
/* ------------------------------------------------------------------ */

const UNSUPPORTED = (name: string): FontMetrics => ({
  name,
  ref: '',
  supported: false,
  bytesPerCode: 1,
  width: () => Number.NaN,
  isWordSpace: () => false,
  ascent: 0.8,
  descent: -0.2,
});

function descriptorMetrics(ctx: PDFContext, font: PDFDict): { ascent: number; descent: number; missing: number } {
  const desc = asDict(ctx, font.get(PDFName.of('FontDescriptor')));
  const ascent = desc ? asNumber(ctx, desc.get(PDFName.of('Ascent'))) : undefined;
  const descent = desc ? asNumber(ctx, desc.get(PDFName.of('Descent'))) : undefined;
  const missing = desc ? asNumber(ctx, desc.get(PDFName.of('MissingWidth'))) : undefined;
  return {
    ascent: ascent && ascent > 0 ? ascent / 1000 : 0.8,
    descent: descent && descent < 0 ? descent / 1000 : -0.2,
    missing: missing ?? 0,
  };
}

export function fontMetrics(ctx: PDFContext, font: PDFDict): FontMetrics {
  const subtype = nameOf(ctx, font.get(PDFName.of('Subtype'))) ?? '';
  const baseFont = nameOf(ctx, font.get(PDFName.of('BaseFont'))) ?? 'Police';

  if (subtype === 'Type0') {
    const encoding = nameOf(ctx, font.get(PDFName.of('Encoding')));
    if (encoding !== 'Identity-H') return UNSUPPORTED(baseFont);
    const descendants = lookup(ctx, font.get(PDFName.of('DescendantFonts')));
    const cid = descendants instanceof PDFArray ? asDict(ctx, descendants.get(0)) : undefined;
    if (!cid) return UNSUPPORTED(baseFont);
    const dw = asNumber(ctx, cid.get(PDFName.of('DW'))) ?? 1000;
    const widths = new Map<number, number>();
    const w = lookup(ctx, cid.get(PDFName.of('W')));
    if (w instanceof PDFArray) {
      for (let i = 0; i < w.size(); ) {
        const first = asNumber(ctx, w.get(i));
        const next = lookup(ctx, w.get(i + 1));
        if (first === undefined) break;
        if (next instanceof PDFArray) {
          for (let k = 0; k < next.size(); k++) widths.set(first + k, asNumber(ctx, next.get(k)) ?? dw);
          i += 2;
        } else {
          const last = asNumber(ctx, next);
          const value = asNumber(ctx, w.get(i + 2)) ?? dw;
          if (last === undefined) break;
          for (let c = first; c <= last && c - first < 65536; c++) widths.set(c, value);
          i += 3;
        }
      }
    }
    const { ascent, descent } = descriptorMetrics(ctx, cid);
    return {
      name: baseFont,
      ref: '',
      supported: true,
      bytesPerCode: 2,
      width: (code) => (widths.get(code) ?? dw) / 1000,
      isWordSpace: () => false,
      ascent,
      descent,
    };
  }

  const firstChar = asNumber(ctx, font.get(PDFName.of('FirstChar'))) ?? 0;
  const widthsArr = lookup(ctx, font.get(PDFName.of('Widths')));
  const { ascent, descent, missing } = descriptorMetrics(ctx, font);

  if (subtype === 'Type3') {
    const matrix = lookup(ctx, font.get(PDFName.of('FontMatrix')));
    const scale = matrix instanceof PDFArray ? (asNumber(ctx, matrix.get(0)) ?? 0.001) : 0.001;
    if (!(widthsArr instanceof PDFArray)) return UNSUPPORTED(baseFont);
    return {
      name: baseFont,
      ref: '',
      supported: true,
      bytesPerCode: 1,
      width: (code) => {
        const v = asNumber(ctx, widthsArr.get(code - firstChar));
        return (v ?? 0) * scale;
      },
      isWordSpace: (code) => code === 32,
      ascent,
      descent,
    };
  }

  if (widthsArr instanceof PDFArray) {
    return {
      name: baseFont,
      ref: '',
      supported: true,
      bytesPerCode: 1,
      width: (code) => {
        const i = code - firstChar;
        const v = i >= 0 && i < widthsArr.size() ? asNumber(ctx, widthsArr.get(i)) : undefined;
        return (v ?? missing) / 1000;
      },
      isWordSpace: (code) => code === 32,
      ascent,
      descent,
    };
  }

  // Police standard sans tableau de largeurs : métriques AFM.
  const standard = standardFontName(baseFont);
  if (!standard) return UNSUPPORTED(baseFont);
  const std = loadStandard(standard);
  const encodingObj = lookup(ctx, font.get(PDFName.of('Encoding')));
  let names: string[];
  if (encodingObj instanceof PDFName) names = baseEncoding(encodingObj.decodeText(), null);
  else if (encodingObj instanceof PDFDict) {
    names = [...baseEncoding(nameOf(ctx, encodingObj.get(PDFName.of('BaseEncoding'))) ?? 'StandardEncoding', null)];
    const diffs = lookup(ctx, encodingObj.get(PDFName.of('Differences')));
    if (diffs instanceof PDFArray) {
      let code = 0;
      for (let i = 0; i < diffs.size(); i++) {
        const item = lookup(ctx, diffs.get(i));
        if (item instanceof PDFNumber) code = item.asNumber();
        else if (item instanceof PDFName) names[code++] = item.decodeText();
      }
    }
  } else names = baseEncoding(undefined, standard === 'Symbol' || standard === 'ZapfDingbats' ? standard : 'Standard');
  return {
    name: baseFont,
    ref: '',
    supported: true,
    bytesPerCode: 1,
    width: (code) => {
      const glyph = names[code];
      const w = glyph ? std.getWidthOfGlyph(glyph) : undefined;
      return typeof w === 'number' ? w / 1000 : Number.NaN;
    },
    isWordSpace: (code) => code === 32,
    ascent: (std.Ascender as number | undefined) ? (std.Ascender as number) / 1000 : ascent,
    descent: (std.Descender as number | undefined) ? (std.Descender as number) / 1000 : descent,
  };
}

/** Découpe les octets d'une chaîne en codes de caractère. */
export function decodeCodes(bytes: Uint8Array, bytesPerCode: 1 | 2): number[] {
  const out: number[] = [];
  if (bytesPerCode === 1) for (const b of bytes) out.push(b);
  else for (let i = 0; i + 1 < bytes.length; i += 2) out.push((bytes[i] << 8) | bytes[i + 1]);
  return out;
}

export function encodeCodes(codes: number[], bytesPerCode: 1 | 2): Uint8Array {
  const out = new Uint8Array(codes.length * bytesPerCode);
  codes.forEach((c, i) => {
    if (bytesPerCode === 1) out[i] = c & 0xff;
    else {
      out[i * 2] = (c >> 8) & 0xff;
      out[i * 2 + 1] = c & 0xff;
    }
  });
  return out;
}
