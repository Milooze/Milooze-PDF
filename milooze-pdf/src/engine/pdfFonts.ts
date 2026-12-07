/**
 * Polices incorporées d'un PDF source, réutilisées telles quelles pour
 * modifier le texte (« Exact Match ») : les glyphes du document lui-même
 * servent au texte corrigé, à l'écran comme à l'export.
 *
 * Le programme de police (FontFile2 TrueType, FontFile3 /OpenType) est lu
 * dans le dictionnaire de police, sa correspondance Unicode → glyphe est
 * reconstituée depuis le PDF (ToUnicode, encodage, CIDToGIDMap), puis la
 * police est recomposée en sfnt chargeable (voir `typo/sfnt.ts`) et
 * enregistrée comme famille dynamique `pdf:<source>:<objet>:<repli>`.
 *
 * Les polices Type 1 (pdfLaTeX, LibreOffice) et CFF nues (« Type1C »,
 * « CIDFontType0C » : InDesign, Illustrator, LuaLaTeX) passent par la
 * conversion OpenType que pdf.js fait déjà pour les afficher (voir
 * `extractConvertedFont` et `pdfjsFonts.ts`).
 *
 * Les sous-ensembles ne contiennent que les glyphes utilisés par le document :
 * un caractère saisi qui en est absent est composé dans la famille de repli
 * (métriquement la plus proche), caractère par caractère (voir
 * `fontCoverage.ts`).
 */
import { Encodings } from '@pdf-lib/standard-fonts';
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef, PDFStream, type PDFContext, type PDFDocument, type PDFObject } from 'pdf-lib';
import type { BuiltinFontFamilyId, FontWeight, PdfFontFamilyId } from '@/state/types';
import { decodeStream } from './content/pageContent';
import { isPdfFamily, parsePdfFamilyId, registerEmbeddedFamily, type EmbeddedFamily } from './fonts';
import { loadSourceDoc } from './sourceDoc';
import { parseSfnt, readCmap, readHead, readNumGlyphs, rebuildFont } from './typo/sfnt';

/* ------------------------------------------------------------------ */
/* Lecture pdf-lib                                                     */
/* ------------------------------------------------------------------ */

function lookup(ctx: PDFContext, obj: PDFObject | undefined): PDFObject | undefined {
  return obj instanceof PDFRef ? ctx.lookup(obj) : obj;
}

function dictOf(ctx: PDFContext, obj: PDFObject | undefined): PDFDict | undefined {
  const o = lookup(ctx, obj);
  if (o instanceof PDFDict) return o;
  if (o instanceof PDFStream) return o.dict;
  return undefined;
}

function nameOf(ctx: PDFContext, obj: PDFObject | undefined): string | undefined {
  const o = lookup(ctx, obj);
  return o instanceof PDFName ? o.decodeText() : undefined;
}

function numberOf(ctx: PDFContext, obj: PDFObject | undefined): number | undefined {
  const o = lookup(ctx, obj);
  return o instanceof PDFNumber ? o.asNumber() : undefined;
}

function streamOf(ctx: PDFContext, obj: PDFObject | undefined): PDFStream | undefined {
  const o = lookup(ctx, obj);
  return o instanceof PDFStream ? o : undefined;
}

/* ------------------------------------------------------------------ */
/* Correspondances de caractères                                       */
/* ------------------------------------------------------------------ */

let glyphNames: Map<string, number> | null = null;

/** Nom de glyphe (liste Adobe des encodages standard) → point de code. */
function glyphNameToUnicode(name: string): number | undefined {
  if (!glyphNames) {
    glyphNames = new Map();
    for (const enc of [Encodings.WinAnsi, Encodings.Symbol, Encodings.ZapfDingbats]) {
      const mappings = (enc as unknown as { unicodeMappings: Record<number, [number, string]> }).unicodeMappings;
      for (const [cp, n] of Object.values(mappings)) if (!glyphNames.has(n)) glyphNames.set(n, cp);
    }
    glyphNames.set('space', 32);
    glyphNames.set('nbspace', 160);
    glyphNames.set('sfthyphen', 173);
    glyphNames.set('Euro', 0x20ac);
    glyphNames.set('bullet', 0x2022);
    glyphNames.set('minus', 0x2212);
  }
  const known = glyphNames.get(name);
  if (known !== undefined) return known;
  const uni = /^uni([0-9A-Fa-f]{4})/.exec(name);
  if (uni) return parseInt(uni[1], 16);
  const u = /^u([0-9A-Fa-f]{4,6})$/.exec(name);
  if (u) return parseInt(u[1], 16);
  // « a65 », « c123 » : code sans sémantique Unicode.
  return undefined;
}

/** Noms de glyphes d'un encodage simple (256 entrées, '' si inconnu). */
function baseEncodingNames(base: string | undefined): string[] {
  const names = new Array<string>(256).fill('');
  const win = (Encodings.WinAnsi as unknown as { unicodeMappings: Record<number, [number, string]> }).unicodeMappings;
  for (const [code, [, n]] of Object.entries(win)) {
    const c = Number(code);
    if (base === 'WinAnsiEncoding' || (c >= 32 && c <= 126)) names[c] = n;
  }
  if (base === 'StandardEncoding' || base === undefined) {
    names[39] = 'quoteright';
    names[96] = 'quoteleft';
  }
  return names;
}

/** Décode une table ToUnicode (bfchar / bfrange) : code → chaîne Unicode. */
export function parseToUnicode(cmap: string): Map<number, string> {
  const out = new Map<number, string>();
  const tokens = cmap.match(/<[0-9A-Fa-f\s]*>|\[|\]|-?\d+|[A-Za-z]+/g) ?? [];
  const hexOf = (t: string) => t.slice(1, -1).replace(/\s+/g, '');
  const strOf = (hex: string) => {
    let s = '';
    for (let i = 0; i + 4 <= hex.length; i += 4) s += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
    if (hex.length % 4 === 2) s += String.fromCharCode(parseInt(hex.slice(-2), 16));
    return s;
  };
  const isHex = (t: string | undefined): t is string => !!t && t.startsWith('<');
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === 'beginbfchar') {
      i++;
      while (i + 1 < tokens.length && tokens[i] !== 'endbfchar') {
        if (isHex(tokens[i]) && isHex(tokens[i + 1])) {
          out.set(parseInt(hexOf(tokens[i]), 16), strOf(hexOf(tokens[i + 1])));
          i += 2;
        } else i++;
      }
    } else if (t === 'beginbfrange') {
      i++;
      while (i + 2 < tokens.length && tokens[i] !== 'endbfrange') {
        if (!isHex(tokens[i]) || !isHex(tokens[i + 1])) {
          i++;
          continue;
        }
        const lo = parseInt(hexOf(tokens[i]), 16);
        const hi = parseInt(hexOf(tokens[i + 1]), 16);
        if (tokens[i + 2] === '[') {
          let k = i + 3;
          let code = lo;
          while (k < tokens.length && tokens[k] !== ']') {
            if (isHex(tokens[k]) && code <= hi) out.set(code++, strOf(hexOf(tokens[k])));
            k++;
          }
          i = k + 1;
        } else if (isHex(tokens[i + 2])) {
          const dst = hexOf(tokens[i + 2]);
          if (hi >= lo && hi - lo < 65536) {
            const base = strOf(dst);
            for (let c = lo; c <= hi; c++) {
              // Le dernier caractère s'incrémente (convention des bfrange).
              const last = base.charCodeAt(base.length - 1) + (c - lo);
              out.set(c, base.slice(0, -1) + String.fromCharCode(last));
            }
          }
          i += 3;
        } else i++;
      }
    }
  }
  return out;
}

/** Correspondance CID → glyphe d'un CIDToGIDMap (flux de paires d'octets) ou identité. */
function cidToGidOf(ctx: PDFContext, cidFont: PDFDict): (cid: number) => number {
  const stream = streamOf(ctx, cidFont.get(PDFName.of('CIDToGIDMap')));
  if (!stream) return (cid) => cid;
  let table: Uint8Array;
  try {
    table = decodeStream(stream);
  } catch {
    return (cid) => cid;
  }
  return (cid) => (cid * 2 + 1 < table.length ? (table[cid * 2] << 8) | table[cid * 2 + 1] : 0);
}

/* ------------------------------------------------------------------ */
/* Extraction                                                          */
/* ------------------------------------------------------------------ */

export interface ExtractedFont {
  /** Nom lisible (famille de la police, sinon BaseFont sans préfixe). */
  label: string;
  bytes: Uint8Array;
  weight: FontWeight;
  italic: boolean;
  serif: boolean;
  mono: boolean;
  cff: boolean;
  unicodeToGid: Map<number, number>;
  /** Nombre de caractères dont la correspondance vient du PDF lui-même. */
  mapped: number;
}

const MEANINGLESS = /^[A-Z]{6}\+|^cidfont|\.tmp$|^font\d*$|^f\d+$|^[a-z]{1,3}\d*$|^(subset|embedded)/i;

function readFamilyName(nameTable: Uint8Array | undefined): string {
  if (!nameTable || nameTable.length < 6) return '';
  const v = new DataView(nameTable.buffer, nameTable.byteOffset, nameTable.byteLength);
  const count = v.getUint16(2);
  const strOff = v.getUint16(4);
  let best = '';
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 12;
    if (at + 12 > nameTable.length) break;
    const platform = v.getUint16(at);
    const nameId = v.getUint16(at + 6);
    const len = v.getUint16(at + 8);
    const off = strOff + v.getUint16(at + 10);
    if (nameId !== 1 && nameId !== 16) continue;
    if (off + len > nameTable.length) continue;
    let s = '';
    if (platform === 3 || platform === 0) for (let k = 0; k + 1 < len; k += 2) s += String.fromCharCode(v.getUint16(off + k));
    else for (let k = 0; k < len; k++) s += String.fromCharCode(nameTable[off + k]);
    s = s.trim();
    if (s && (nameId === 16 || !best)) best = s;
  }
  return best;
}

function cleanBaseFont(baseFont: string): string {
  const name = baseFont.replace(/^[A-Z]{6}\+/, '');
  // « Arial-BoldMT », « Calibri,Bold », « TimesNewRomanPS-BoldItalicMT ».
  const stem = name.split(/[,-]/)[0].replace(/(PS|MT|PSMT)$/i, '').replace(/([a-z])([A-Z])/g, '$1 $2');
  return stem.trim();
}

function weightFromName(name: string): FontWeight | null {
  const l = name.toLowerCase();
  if (/black|heavy|extrabold|ultrabold/.test(l)) return 700;
  if (/semibold|demibold|demi\b/.test(l)) return 600;
  if (/bold/.test(l)) return 700;
  if (/medium/.test(l)) return 500;
  if (/light|thin|regular|book|roman|normal/.test(l)) return 400;
  return null;
}

/**
 * Extrait et recompose la police incorporée d'un dictionnaire de police.
 * Renvoie null si le programme est absent, d'un format que seul pdf.js sait
 * lire (Type 1, CFF nu : voir `extractConvertedFont`), Type 3 ou inexploitable.
 */
export function extractEmbeddedFont(ctx: PDFContext, font: PDFDict): ExtractedFont | null {
  const subtype = nameOf(ctx, font.get(PDFName.of('Subtype'))) ?? '';
  const baseFont = nameOf(ctx, font.get(PDFName.of('BaseFont'))) ?? '';
  if (subtype === 'Type3') return null;

  let descriptor: PDFDict | undefined;
  let cidFont: PDFDict | undefined;
  if (subtype === 'Type0') {
    if (nameOf(ctx, font.get(PDFName.of('Encoding'))) !== 'Identity-H') return null;
    const descendants = lookup(ctx, font.get(PDFName.of('DescendantFonts')));
    cidFont = descendants instanceof PDFArray ? dictOf(ctx, descendants.get(0)) : undefined;
    if (!cidFont) return null;
    descriptor = dictOf(ctx, cidFont.get(PDFName.of('FontDescriptor')));
  } else descriptor = dictOf(ctx, font.get(PDFName.of('FontDescriptor')));
  if (!descriptor) return null;

  // Programme de police : TrueType (FontFile2) ou OpenType (FontFile3 /OpenType).
  let program: PDFStream | undefined = streamOf(ctx, descriptor.get(PDFName.of('FontFile2')));
  if (!program) {
    const ff3 = streamOf(ctx, descriptor.get(PDFName.of('FontFile3')));
    if (ff3 && nameOf(ctx, ff3.dict.get(PDFName.of('Subtype'))) === 'OpenType') program = ff3;
  }
  if (!program) return null;
  let raw: Uint8Array;
  try {
    raw = decodeStream(program);
  } catch {
    return null;
  }
  const sfnt = parseSfnt(raw);
  if (!sfnt) return null;
  const cmap = readCmap(sfnt.tables.get('cmap'));
  const hasCmap = sfnt.tables.has('cmap');

  // ToUnicode : code → texte.
  const toUnicodeStream = streamOf(ctx, font.get(PDFName.of('ToUnicode')));
  let toUnicode = new Map<number, string>();
  if (toUnicodeStream) {
    try {
      toUnicode = parseToUnicode(new TextDecoder('latin1').decode(decodeStream(toUnicodeStream)));
    } catch {
      toUnicode = new Map();
    }
  }
  const flags = numberOf(ctx, descriptor.get(PDFName.of('Flags'))) ?? 0;
  const symbolic = (flags & 4) !== 0 && (flags & 32) === 0;

  const unicodeToGid = new Map<number, number>();
  const put = (text: string | undefined, gid: number) => {
    if (!text || gid <= 0) return;
    const cps = [...text];
    if (cps.length !== 1) return;
    const cp = cps[0].codePointAt(0)!;
    if (!unicodeToGid.has(cp)) unicodeToGid.set(cp, gid);
  };

  if (cidFont) {
    const gidOf = cidToGidOf(ctx, cidFont);
    for (const [cid, text] of toUnicode) put(text, gidOf(cid));
  } else {
    // Police simple : 256 codes, encodage de base + différences.
    const encodingObj = lookup(ctx, font.get(PDFName.of('Encoding')));
    let names: string[] | null = null;
    let differences = false;
    if (encodingObj instanceof PDFName) names = baseEncodingNames(encodingObj.decodeText());
    else if (encodingObj instanceof PDFDict) {
      names = baseEncodingNames(nameOf(ctx, encodingObj.get(PDFName.of('BaseEncoding'))) ?? (symbolic ? '' : 'StandardEncoding'));
      const diffs = lookup(ctx, encodingObj.get(PDFName.of('Differences')));
      if (diffs instanceof PDFArray) {
        let code = 0;
        for (let i = 0; i < diffs.size(); i++) {
          const item = lookup(ctx, diffs.get(i));
          if (item instanceof PDFNumber) code = item.asNumber();
          else if (item instanceof PDFName && code < 256) {
            names[code++] = item.decodeText();
            differences = true;
          }
        }
      }
    } else if (!symbolic) names = baseEncodingNames('StandardEncoding');
    const gidFor = (code: number, unicode: number | undefined): number => {
      if (!hasCmap) return code;
      const sym = cmap.symbol;
      if (symbolic && !differences) {
        const g = sym.get(code) ?? sym.get(0xf000 + code) ?? sym.get(0xf100 + code) ?? sym.get(0xf200 + code) ?? cmap.mac.get(code);
        if (g) return g;
      }
      if (unicode !== undefined) {
        const g = cmap.unicode.get(unicode);
        if (g) return g;
      }
      return sym.get(code) ?? sym.get(0xf000 + code) ?? sym.get(0xf100 + code) ?? sym.get(0xf200 + code) ?? cmap.mac.get(code) ?? 0;
    };
    for (let code = 0; code < 256; code++) {
      const name = names?.[code] ?? '';
      let unicode: number | undefined;
      const tu = toUnicode.get(code);
      if (tu && [...tu].length === 1) unicode = tu.codePointAt(0);
      else if (name) unicode = glyphNameToUnicode(name);
      if (unicode === undefined) continue;
      let gid = gidFor(code, unicode);
      // Noms « gXX » / « glyphXX » / « index » : numéro de glyphe explicite.
      const explicit = /^(?:g|glyph|index|G)(\d+)$/.exec(name);
      if (!gid && explicit) gid = Number(explicit[1]);
      put(String.fromCodePoint(unicode), gid);
    }
  }
  const mapped = unicodeToGid.size;
  if (!mapped && !cmap.unicode.size) return null;

  const style = fontStyle(ctx, baseFont, descriptor, sfnt.tables, true);
  const rebuilt = rebuildFont(raw, { unicodeToGid, family: style.label, psName: style.psName, weightClass: style.weight, italic: style.italic, italicAngle: style.italicAngle, fixedPitch: style.mono });
  if (!rebuilt) return null;
  const { label, weight, italic, serif, mono } = style;
  return { label, bytes: rebuilt.bytes, weight, italic, serif, mono, cff: rebuilt.cff, unicodeToGid: rebuilt.unicodeToGid, mapped };
}

interface FontStyle {
  label: string;
  psName: string;
  weight: FontWeight;
  italic: boolean;
  italicAngle: number;
  serif: boolean;
  mono: boolean;
}

/**
 * Nom et style d'une police incorporée : nom de la police, BaseFont,
 * descripteur et, quand elles viennent du document (`trustTables`), les
 * tables head / OS/2 du programme.
 */
function fontStyle(ctx: PDFContext, baseFont: string, descriptor: PDFDict, tables: Map<string, Uint8Array>, trustTables: boolean): FontStyle {
  const flags = numberOf(ctx, descriptor.get(PDFName.of('Flags'))) ?? 0;
  const head = trustTables ? readHead(tables.get('head')) : null;
  const os2 = trustTables ? tables.get('OS/2') : undefined;
  const os2View = os2 && os2.length >= 64 ? new DataView(os2.buffer, os2.byteOffset, os2.byteLength) : null;
  const familyName = readFamilyName(tables.get('name'));
  const label = familyName && !MEANINGLESS.test(familyName) ? familyName : cleanBaseFont(baseFont) && !MEANINGLESS.test(cleanBaseFont(baseFont)) ? cleanBaseFont(baseFont) : 'Police incorporée';
  const italicAngle = numberOf(ctx, descriptor.get(PDFName.of('ItalicAngle'))) ?? 0;
  const italic =
    /italic|oblique/i.test(baseFont) || (flags & 64) !== 0 || italicAngle !== 0 || ((head?.macStyle ?? 0) & 2) !== 0 || ((os2View?.getUint16(62) ?? 0) & 1) !== 0;
  let weight: FontWeight | null = weightFromName(baseFont);
  if (weight === null && os2View) {
    const wc = os2View.getUint16(4);
    if (wc >= 100 && wc <= 900) weight = wc >= 650 ? 700 : wc >= 550 ? 600 : wc >= 450 ? 500 : 400;
  }
  if (weight === null) {
    const fw = numberOf(ctx, descriptor.get(PDFName.of('FontWeight')));
    if (fw) weight = fw >= 650 ? 700 : fw >= 550 ? 600 : fw >= 450 ? 500 : 400;
  }
  if (weight === null && (((head?.macStyle ?? 0) & 1) !== 0 || (flags & 262144) !== 0)) weight = 700;
  if (weight === null) weight = 400;
  const psName = (label.replace(/[^A-Za-z0-9]/g, '') || 'EmbeddedFont').slice(0, 40);
  return { label, psName, weight, italic, italicAngle, serif: (flags & 2) !== 0, mono: (flags & 1) !== 0 };
}

/* ------------------------------------------------------------------ */
/* Polices converties par pdf.js (Type 1, CFF nus)                     */
/* ------------------------------------------------------------------ */

/**
 * Programme de police converti en OpenType par pdf.js pour l'affichage
 * (Type 1 de pdfLaTeX ou LibreOffice, CFF nus « Type1C » / « CIDFontType0C »
 * d'InDesign, Illustrator, LuaLaTeX…), avec la correspondance code → caractère
 * de la police convertie.
 */
export interface ConvertedProgram {
  data: Uint8Array;
  /** Code (ou CID) → caractère dans la `cmap` de la police convertie (Map chez pdf.js). */
  toFontChar: Map<number, number> | ArrayLike<number> | Record<number, number>;
  /** Encodage interne (noms de glyphes) des polices simples sans /Encoding. */
  defaultEncoding?: ArrayLike<string | undefined>;
}

function fontParts(ctx: PDFContext, font: PDFDict): { subtype: string; baseFont: string; descriptor?: PDFDict; cidFont?: PDFDict } {
  const subtype = nameOf(ctx, font.get(PDFName.of('Subtype'))) ?? '';
  const baseFont = nameOf(ctx, font.get(PDFName.of('BaseFont'))) ?? '';
  if (subtype === 'Type0') {
    const descendants = lookup(ctx, font.get(PDFName.of('DescendantFonts')));
    const cidFont = descendants instanceof PDFArray ? dictOf(ctx, descendants.get(0)) : undefined;
    return { subtype, baseFont, cidFont, descriptor: cidFont ? dictOf(ctx, cidFont.get(PDFName.of('FontDescriptor'))) : undefined };
  }
  return { subtype, baseFont, descriptor: dictOf(ctx, font.get(PDFName.of('FontDescriptor'))) };
}

/** La police a-t-elle un programme incorporé (hors Type 3) ? */
export function hasEmbeddedProgram(ctx: PDFContext, font: PDFDict): boolean {
  const { subtype, descriptor } = fontParts(ctx, font);
  if (subtype === 'Type3' || !descriptor) return false;
  return ['FontFile', 'FontFile2', 'FontFile3'].some((k) => !!streamOf(ctx, descriptor.get(PDFName.of(k))));
}

/** Ressemblance entre le nom d'une police vue par pdf.js et le BaseFont du PDF (0 : autre police). */
export function fontNameScore(pdfjsName: string | undefined, baseFont: string): number {
  if (!pdfjsName || !baseFont) return 0;
  const norm = (n: string) => n.replace(/^[A-Z]{6}\+/, '').replace(/-Identity-[HV]$/, '').toLowerCase();
  if (pdfjsName === baseFont) return 3;
  if (norm(pdfjsName) === norm(baseFont)) return 2;
  return norm(pdfjsName).includes(norm(baseFont)) || norm(baseFont).includes(norm(pdfjsName)) ? 1 : 0;
}

/**
 * Recompose une police Type 1 / CFF à partir de sa conversion OpenType par
 * pdf.js : Unicode → code (ToUnicode, encodage) → caractère de la police
 * convertie → glyphe.
 */
export function extractConvertedFont(ctx: PDFContext, font: PDFDict, program: ConvertedProgram): ExtractedFont | null {
  const { subtype, baseFont, descriptor, cidFont } = fontParts(ctx, font);
  if (subtype === 'Type3' || !descriptor) return null;
  const sfnt = parseSfnt(program.data);
  if (!sfnt) return null;
  const cmap = readCmap(sfnt.tables.get('cmap'));
  const glyphOf = (fc: number) => cmap.unicode.get(fc) ?? cmap.symbol.get(fc) ?? cmap.mac.get(fc) ?? 0;
  const explicit = (code: number): number | undefined => {
    const m = program.toFontChar;
    const v = m instanceof Map ? m.get(code) : (m as Record<number, number | undefined>)[code];
    return typeof v === 'number' ? v : undefined;
  };
  // Glyphe d'un code : caractère attribué par pdf.js (zone privée), sinon la
  // cmap convertie, qui associe aussi l'Unicode de chaque glyphe, sinon le code brut.
  const gidOf = (code: number, cp: number | undefined) => {
    const fc = explicit(code);
    return (fc !== undefined ? glyphOf(fc) : 0) || (cp !== undefined ? glyphOf(cp) : 0) || glyphOf(code);
  };
  let toUnicode = new Map<number, string>();
  const toUnicodeStream = streamOf(ctx, font.get(PDFName.of('ToUnicode')));
  if (toUnicodeStream) {
    try {
      toUnicode = parseToUnicode(new TextDecoder('latin1').decode(decodeStream(toUnicodeStream)));
    } catch {
      toUnicode = new Map();
    }
  }
  // pdf.js copie le glyphe .notdef d'un CFF en dernière position et y envoie
  // les codes sans glyphe : ce n'est pas un caractère de la police.
  const cffProgram = !!streamOf(ctx, descriptor.get(PDFName.of('FontFile3')));
  const notdefCopy = cffProgram ? readNumGlyphs(sfnt.tables.get('maxp')) - 1 : -1;
  const unicodeToGid = new Map<number, number>();
  const put = (cp: number | undefined, gid: number) => {
    if (cp === undefined || gid <= 0 || gid === notdefCopy || unicodeToGid.has(cp)) return;
    unicodeToGid.set(cp, gid);
  };
  const single = (t: string | undefined) => (t && [...t].length === 1 ? t.codePointAt(0) : undefined);
  if (cidFont) {
    for (const [code, text] of toUnicode) put(single(text), gidOf(code, single(text)));
  } else {
    // Noms de glyphes : /Encoding (+ /Differences) du PDF, sinon encodage interne de la police.
    const encodingObj = lookup(ctx, font.get(PDFName.of('Encoding')));
    let names: string[] = Array.from({ length: 256 }, (_, c) => program.defaultEncoding?.[c] ?? '');
    if (encodingObj instanceof PDFName) names = baseEncodingNames(encodingObj.decodeText());
    else if (encodingObj instanceof PDFDict) {
      const base = nameOf(ctx, encodingObj.get(PDFName.of('BaseEncoding')));
      if (base) names = baseEncodingNames(base);
      const diffs = lookup(ctx, encodingObj.get(PDFName.of('Differences')));
      if (diffs instanceof PDFArray) {
        let code = 0;
        for (let i = 0; i < diffs.size(); i++) {
          const item = lookup(ctx, diffs.get(i));
          if (item instanceof PDFNumber) code = item.asNumber();
          else if (item instanceof PDFName && code < 256) names[code++] = item.decodeText();
        }
      }
    }
    for (let code = 0; code < 256; code++) {
      const cp = single(toUnicode.get(code)) ?? (names[code] ? glyphNameToUnicode(names[code]) : undefined);
      if (cp !== undefined) put(cp, gidOf(code, cp));
    }
  }
  if (!unicodeToGid.size) return null;
  const style = fontStyle(ctx, baseFont, descriptor, sfnt.tables, false);
  const rebuilt = rebuildFont(program.data, {
    unicodeToGid,
    family: style.label,
    psName: style.psName,
    weightClass: style.weight,
    italic: style.italic,
    italicAngle: style.italicAngle,
    fixedPitch: style.mono,
    rebuildOs2: true,
    mergeFontCmap: false,
  });
  if (!rebuilt) return null;
  const { label, weight, italic, serif, mono } = style;
  return { label, bytes: rebuilt.bytes, weight, italic, serif, mono, cff: rebuilt.cff, unicodeToGid: rebuilt.unicodeToGid, mapped: unicodeToGid.size };
}

/** Première page dont les ressources (formulaires XObject compris) utilisent la police `ref`. */
export function pageUsingFont(doc: PDFDocument, ref: PDFRef): number {
  const ctx = doc.context;
  const uses = (resources: PDFDict | undefined, depth: number, seen: Set<PDFDict>): boolean => {
    if (!resources || seen.has(resources) || depth > 4) return false;
    seen.add(resources);
    const fonts = dictOf(ctx, resources.get(PDFName.of('Font')));
    if (fonts) for (const [, v] of fonts.entries()) if (v instanceof PDFRef && v.objectNumber === ref.objectNumber && v.generationNumber === ref.generationNumber) return true;
    const xobjects = dictOf(ctx, resources.get(PDFName.of('XObject')));
    if (xobjects)
      for (const [, v] of xobjects.entries()) {
        const x = lookup(ctx, v);
        if (x instanceof PDFStream && uses(dictOf(ctx, x.dict.get(PDFName.of('Resources'))), depth + 1, seen)) return true;
      }
    return false;
  };
  const pages = doc.getPages();
  for (let i = 0; i < pages.length; i++) {
    if (uses(dictOf(ctx, pages[i].node.Resources()), 0, new Set())) return i;
  }
  return -1;
}

/* ------------------------------------------------------------------ */
/* Familles dynamiques                                                 */
/* ------------------------------------------------------------------ */

const pending = new Map<string, Promise<EmbeddedFamily | null>>();

/** Identifiant de famille pour une police incorporée (référence d'objet « 12 0 R »). */
export function embeddedFamilyId(sourceId: string, ref: string, fallback: BuiltinFontFamilyId): PdfFontFamilyId | null {
  const m = /^(\d+)\s+(\d+)\s+R$/.exec(ref.trim());
  if (!m) return null;
  return `pdf:${sourceId}:${m[1]}-${m[2]}:${fallback}`;
}

/**
 * Charge (une fois) la police incorporée désignée par un identifiant de
 * famille et l'enregistre pour l'aperçu, la mesure et l'export. Renvoie null
 * si elle n'est pas réutilisable (format non géré, source fermée).
 */
export function loadEmbeddedFamily(id: string): Promise<EmbeddedFamily | null> {
  if (!isPdfFamily(id)) return Promise.resolve(null);
  let p = pending.get(id);
  if (!p) {
    p = (async () => {
      const parsed = parsePdfFamilyId(id);
      if (!parsed) return null;
      const m = /^(\d+)-(\d+)$/.exec(parsed.ref);
      if (!m) return null;
      const doc = await loadSourceDoc(parsed.sourceId);
      const ref = PDFRef.of(Number(m[1]), Number(m[2]));
      const dict = dictOf(doc.context, ref);
      if (!dict) return null;
      let font = extractEmbeddedFont(doc.context, dict);
      // Type 1, CFF nu, encodage CID non Identity : conversion de pdf.js.
      if (!font && hasEmbeddedProgram(doc.context, dict)) {
        const pageIndex = pageUsingFont(doc, ref);
        const baseFont = fontParts(doc.context, dict).baseFont;
        const { convertedProgram } = await import('./pdfjsFonts');
        const program = pageIndex >= 0 ? await convertedProgram(parsed.sourceId, pageIndex, (name) => fontNameScore(name, baseFont)).catch(() => null) : null;
        if (program) font = extractConvertedFont(doc.context, dict, program);
      }
      if (!font) return null;
      return registerEmbeddedFamily(id as PdfFontFamilyId, font);
    })();
    p.catch(() => pending.delete(id));
    pending.set(id, p);
  }
  return p;
}
