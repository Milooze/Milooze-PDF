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
 * Les sous-ensembles ne contiennent que les glyphes utilisés par le document :
 * un caractère saisi qui en est absent est composé dans la famille de repli
 * (métriquement la plus proche), caractère par caractère (voir
 * `fontCoverage.ts`).
 */
import { Encodings } from '@pdf-lib/standard-fonts';
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef, PDFStream, type PDFContext, type PDFObject } from 'pdf-lib';
import type { BuiltinFontFamilyId, FontWeight, PdfFontFamilyId } from '@/state/types';
import { decodeStream } from './content/pageContent';
import { isPdfFamily, parsePdfFamilyId, registerEmbeddedFamily, type EmbeddedFamily } from './fonts';
import { loadSourceDoc } from './sourceDoc';
import { parseSfnt, readCmap, readHead, rebuildFont } from './typo/sfnt';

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
 * Renvoie null si le programme est absent, d'un format non géré (Type1, CFF nu,
 * Type3) ou inexploitable.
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

  // Style : nom, descripteur, tables de la police.
  const head = readHead(sfnt.tables.get('head'));
  const os2 = sfnt.tables.get('OS/2');
  const os2View = os2 && os2.length >= 64 ? new DataView(os2.buffer, os2.byteOffset, os2.byteLength) : null;
  const familyName = readFamilyName(sfnt.tables.get('name'));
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
  const mono = (flags & 1) !== 0;
  const serif = (flags & 2) !== 0;
  const psName = (label.replace(/[^A-Za-z0-9]/g, '') || 'EmbeddedFont').slice(0, 40);

  const rebuilt = rebuildFont(raw, { unicodeToGid, family: label, psName, weightClass: weight, italic, italicAngle, fixedPitch: mono });
  if (!rebuilt) return null;
  return { label, bytes: rebuilt.bytes, weight, italic, serif, mono, cff: rebuilt.cff, unicodeToGid: rebuilt.unicodeToGid, mapped };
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
      const dict = dictOf(doc.context, PDFRef.of(Number(m[1]), Number(m[2])));
      if (!dict) return null;
      const font = extractEmbeddedFont(doc.context, dict);
      if (!font) return null;
      return registerEmbeddedFamily(id as PdfFontFamilyId, font);
    })();
    p.catch(() => pending.delete(id));
    pending.set(id, p);
  }
  return p;
}
