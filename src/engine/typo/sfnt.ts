/**
 * Lecture et reconstruction de polices sfnt (TrueType / OpenType), pour
 * réutiliser telles quelles les polices incorporées dans un PDF.
 *
 * Un programme de police incorporé est presque toujours un sous-ensemble
 * dépouillé : sans `name`, `OS/2` ni `post`, avec une table `cmap` partielle
 * ou absente (les codes du PDF désignent directement les glyphes). Les
 * navigateurs refusent de telles polices. On les recompose ici : tables
 * indispensables conservées, tables manquantes synthétisées, `cmap` Unicode
 * reconstruite depuis la correspondance du PDF, tables de positionnement
 * (GPOS, kern…) retirées pour que la mise en forme reproduise exactement les
 * avances nominales du PDF.
 */

export interface SfntFont {
  /** Étiquette de version : 0x00010000 / 'true' (TrueType), 'OTTO' (CFF). */
  flavor: number;
  tables: Map<string, Uint8Array>;
}

const TAG_TRUETYPE = 0x00010000;
const TAG_TRUE = 0x74727565; // 'true'
const TAG_OTTO = 0x4f54544f; // 'OTTO'
const TAG_TTCF = 0x74746366; // 'ttcf'

function tagOf(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
}

/** Lit la table des matières d'une police sfnt (première fonte d'une collection). */
export function parseSfnt(bytes: Uint8Array): SfntFont | null {
  if (bytes.length < 12) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let base = 0;
  let flavor = view.getUint32(0);
  if (flavor === TAG_TTCF) {
    if (bytes.length < 16) return null;
    base = view.getUint32(12);
    if (base + 12 > bytes.length) return null;
    flavor = view.getUint32(base);
  }
  if (flavor !== TAG_TRUETYPE && flavor !== TAG_TRUE && flavor !== TAG_OTTO) return null;
  const numTables = view.getUint16(base + 4);
  if (base + 12 + numTables * 16 > bytes.length) return null;
  const tables = new Map<string, Uint8Array>();
  for (let i = 0; i < numTables; i++) {
    const at = base + 12 + i * 16;
    const tag = tagOf(bytes, at);
    const offset = view.getUint32(at + 8);
    const length = view.getUint32(at + 12);
    if (offset > bytes.length) continue;
    tables.set(tag, bytes.subarray(offset, Math.min(bytes.length, offset + length)));
  }
  return { flavor, tables };
}

function checksum(data: Uint8Array): number {
  let sum = 0;
  const n = data.length;
  for (let i = 0; i < n; i += 4) {
    const word = ((data[i] << 24) | ((data[i + 1] ?? 0) << 16) | ((data[i + 2] ?? 0) << 8) | (data[i + 3] ?? 0)) >>> 0;
    sum = (sum + word) >>> 0;
  }
  return sum;
}

/** Assemble une police sfnt (tables alignées, sommes de contrôle, `head.checkSumAdjustment`). */
export function buildSfnt(flavor: number, tables: Map<string, Uint8Array>): Uint8Array {
  const tags = [...tables.keys()].sort();
  const numTables = tags.length;
  const headerSize = 12 + numTables * 16;
  let size = headerSize;
  for (const t of tags) size += (tables.get(t)!.length + 3) & ~3;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setUint32(0, flavor);
  view.setUint16(4, numTables);
  let entrySelector = 0;
  while (1 << (entrySelector + 1) <= numTables) entrySelector++;
  const searchRange = (1 << entrySelector) * 16;
  view.setUint16(6, searchRange);
  view.setUint16(8, entrySelector);
  view.setUint16(10, numTables * 16 - searchRange);
  let cursor = headerSize;
  let headOffset = -1;
  tags.forEach((tag, i) => {
    const data = tables.get(tag)!;
    const at = 12 + i * 16;
    for (let k = 0; k < 4; k++) out[at + k] = tag.charCodeAt(k);
    if (tag === 'head') {
      // Somme calculée avec checkSumAdjustment à zéro.
      const copy = data.slice();
      if (copy.length >= 12) new DataView(copy.buffer).setUint32(8, 0);
      view.setUint32(at + 4, checksum(copy));
      headOffset = cursor;
    } else view.setUint32(at + 4, checksum(data));
    view.setUint32(at + 8, cursor);
    view.setUint32(at + 12, data.length);
    out.set(data, cursor);
    cursor += (data.length + 3) & ~3;
  });
  if (headOffset >= 0 && headOffset + 12 <= out.length) {
    view.setUint32(headOffset + 8, 0);
    const total = checksum(out);
    view.setUint32(headOffset + 8, (0xb1b0afba - total) >>> 0);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Lecture des tables                                                  */
/* ------------------------------------------------------------------ */

export interface HeadInfo {
  unitsPerEm: number;
  macStyle: number;
  indexToLocFormat: number;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

export function readHead(data: Uint8Array | undefined): HeadInfo | null {
  if (!data || data.length < 54) return null;
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const unitsPerEm = v.getUint16(18);
  if (unitsPerEm < 16 || unitsPerEm > 16384) return null;
  return { unitsPerEm, macStyle: v.getUint16(44), indexToLocFormat: v.getInt16(50), xMin: v.getInt16(36), yMin: v.getInt16(38), xMax: v.getInt16(40), yMax: v.getInt16(42) };
}

export interface HheaInfo {
  ascender: number;
  descender: number;
  lineGap: number;
  numberOfHMetrics: number;
}

export function readHhea(data: Uint8Array | undefined): HheaInfo | null {
  if (!data || data.length < 36) return null;
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return { ascender: v.getInt16(4), descender: v.getInt16(6), lineGap: v.getInt16(8), numberOfHMetrics: v.getUint16(34) };
}

export function readNumGlyphs(maxp: Uint8Array | undefined): number {
  if (!maxp || maxp.length < 6) return 0;
  return new DataView(maxp.buffer, maxp.byteOffset, maxp.byteLength).getUint16(4);
}

/** Avances horizontales (unités de police) de chaque glyphe. */
export function readAdvances(hmtx: Uint8Array | undefined, numberOfHMetrics: number, numGlyphs: number): number[] | null {
  if (!hmtx || numberOfHMetrics === 0 || hmtx.length < numberOfHMetrics * 4) return null;
  const v = new DataView(hmtx.buffer, hmtx.byteOffset, hmtx.byteLength);
  const out: number[] = new Array(numGlyphs);
  for (let g = 0; g < numGlyphs; g++) out[g] = v.getUint16(Math.min(g, numberOfHMetrics - 1) * 4);
  return out;
}

export interface CmapMaps {
  /** Unicode → glyphe ((3,1), (3,10), (0,x)). */
  unicode: Map<number, number>;
  /** Code symbolique (3,0) → glyphe. */
  symbol: Map<number, number>;
  /** Code Mac Roman (1,0) → glyphe. */
  mac: Map<number, number>;
}

function readSubtable(data: Uint8Array, offset: number, into: Map<number, number>): void {
  if (offset + 4 > data.length) return;
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const format = v.getUint16(offset);
  const put = (code: number, gid: number) => {
    if (gid !== 0 && !into.has(code)) into.set(code, gid);
  };
  if (format === 0) {
    for (let c = 0; c < 256 && offset + 6 + c < data.length; c++) put(c, data[offset + 6 + c]);
  } else if (format === 4) {
    const segX2 = v.getUint16(offset + 6);
    const seg = segX2 / 2;
    const ends = offset + 14;
    const starts = ends + segX2 + 2;
    const deltas = starts + segX2;
    const rangeOffsets = deltas + segX2;
    for (let s = 0; s < seg; s++) {
      if (rangeOffsets + s * 2 + 2 > data.length) break;
      const end = v.getUint16(ends + s * 2);
      const start = v.getUint16(starts + s * 2);
      const delta = v.getUint16(deltas + s * 2);
      const ro = v.getUint16(rangeOffsets + s * 2);
      if (start > end || start === 0xffff) continue;
      for (let c = start; c <= end && c !== 0xffff; c++) {
        let gid: number;
        if (ro === 0) gid = (c + delta) & 0xffff;
        else {
          const at = rangeOffsets + s * 2 + ro + (c - start) * 2;
          if (at + 2 > data.length) continue;
          gid = v.getUint16(at);
          if (gid !== 0) gid = (gid + delta) & 0xffff;
        }
        put(c, gid);
      }
    }
  } else if (format === 6) {
    const first = v.getUint16(offset + 6);
    const count = v.getUint16(offset + 8);
    for (let i = 0; i < count && offset + 10 + i * 2 + 2 <= data.length; i++) put(first + i, v.getUint16(offset + 10 + i * 2));
  } else if (format === 12) {
    const groups = v.getUint32(offset + 12);
    for (let g = 0; g < groups; g++) {
      const at = offset + 16 + g * 12;
      if (at + 12 > data.length) break;
      const start = v.getUint32(at);
      const end = v.getUint32(at + 4);
      const gid = v.getUint32(at + 8);
      if (end - start > 0x10000) continue;
      for (let c = start; c <= end; c++) put(c, gid + (c - start));
    }
  }
}

/** Lit les sous-tables utiles d'une `cmap` (formats 0, 4, 6 et 12). */
export function readCmap(data: Uint8Array | undefined): CmapMaps {
  const maps: CmapMaps = { unicode: new Map(), symbol: new Map(), mac: new Map() };
  if (!data || data.length < 4) return maps;
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const n = v.getUint16(2);
  const entries: { platform: number; encoding: number; offset: number }[] = [];
  for (let i = 0; i < n && 4 + i * 8 + 8 <= data.length; i++) {
    const at = 4 + i * 8;
    entries.push({ platform: v.getUint16(at), encoding: v.getUint16(at + 2), offset: v.getUint32(at + 4) });
  }
  // Les sous-tables Unicode les plus complètes d'abord.
  const rank = (e: { platform: number; encoding: number }) =>
    e.platform === 3 && e.encoding === 10 ? 0 : e.platform === 0 && (e.encoding === 4 || e.encoding === 6) ? 1 : e.platform === 3 && e.encoding === 1 ? 2 : e.platform === 0 ? 3 : 9;
  for (const e of entries.sort((a, b) => rank(a) - rank(b))) {
    if (e.platform === 3 && (e.encoding === 1 || e.encoding === 10)) readSubtable(data, e.offset, maps.unicode);
    else if (e.platform === 0) readSubtable(data, e.offset, maps.unicode);
    else if (e.platform === 3 && e.encoding === 0) readSubtable(data, e.offset, maps.symbol);
    else if (e.platform === 1 && e.encoding === 0) readSubtable(data, e.offset, maps.mac);
  }
  return maps;
}

/* ------------------------------------------------------------------ */
/* Synthèse des tables                                                 */
/* ------------------------------------------------------------------ */

class Writer {
  private buf = new Uint8Array(256);
  private view = new DataView(this.buf.buffer);
  length = 0;
  private ensure(n: number) {
    if (this.length + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.length + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf);
    this.buf = next;
    this.view = new DataView(next.buffer);
  }
  u8(v: number) {
    this.ensure(1);
    this.buf[this.length++] = v & 0xff;
  }
  u16(v: number) {
    this.ensure(2);
    this.view.setUint16(this.length, v & 0xffff);
    this.length += 2;
  }
  i16(v: number) {
    this.ensure(2);
    this.view.setInt16(this.length, Math.max(-32768, Math.min(32767, Math.round(v))));
    this.length += 2;
  }
  u32(v: number) {
    this.ensure(4);
    this.view.setUint32(this.length, v >>> 0);
    this.length += 4;
  }
  bytes(b: Uint8Array) {
    this.ensure(b.length);
    this.buf.set(b, this.length);
    this.length += b.length;
  }
  setU16(at: number, v: number) {
    this.view.setUint16(at, v & 0xffff);
  }
  setU32(at: number, v: number) {
    this.view.setUint32(at, v >>> 0);
  }
  done(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

function format4(map: Map<number, number>): Uint8Array {
  const codes = [...map.keys()].filter((c) => c < 0xffff && !(c >= 0xd800 && c <= 0xdfff)).sort((a, b) => a - b);
  // Segments de codes consécutifs à glyphes consécutifs (idDelta seul).
  const segs: { start: number; end: number; delta: number }[] = [];
  for (const c of codes) {
    const g = map.get(c)!;
    const last = segs[segs.length - 1];
    if (last && c === last.end + 1 && ((c + last.delta) & 0xffff) === g) last.end = c;
    else segs.push({ start: c, end: c, delta: (g - c) & 0xffff });
  }
  segs.push({ start: 0xffff, end: 0xffff, delta: 1 });
  const segCount = segs.length;
  const w = new Writer();
  w.u16(4);
  w.u16(16 + segCount * 8);
  w.u16(0);
  w.u16(segCount * 2);
  let entrySelector = 0;
  while (1 << (entrySelector + 1) <= segCount) entrySelector++;
  const searchRange = 2 * (1 << entrySelector);
  w.u16(searchRange);
  w.u16(entrySelector);
  w.u16(segCount * 2 - searchRange);
  for (const s of segs) w.u16(s.end);
  w.u16(0);
  for (const s of segs) w.u16(s.start);
  for (const s of segs) w.u16(s.delta);
  for (let i = 0; i < segCount; i++) w.u16(0);
  return w.done();
}

function format12(map: Map<number, number>): Uint8Array {
  const codes = [...map.keys()].filter((c) => !(c >= 0xd800 && c <= 0xdfff)).sort((a, b) => a - b);
  const groups: { start: number; end: number; gid: number }[] = [];
  for (const c of codes) {
    const g = map.get(c)!;
    const last = groups[groups.length - 1];
    if (last && c === last.end + 1 && g === last.gid + (c - last.start)) last.end = c;
    else groups.push({ start: c, end: c, gid: g });
  }
  const w = new Writer();
  w.u16(12);
  w.u16(0);
  w.u32(16 + groups.length * 12);
  w.u32(0);
  w.u32(groups.length);
  for (const g of groups) {
    w.u32(g.start);
    w.u32(g.end);
    w.u32(g.gid);
  }
  return w.done();
}

/** Table `cmap` Unicode (sous-tables (0,3) et (3,1) au format 4, (0,4) et (3,10) au format 12 au-delà du plan de base). */
export function buildCmap(unicodeToGid: Map<number, number>): Uint8Array {
  const clean = new Map<number, number>();
  for (const [c, g] of unicodeToGid) if (c >= 0 && c <= 0x10ffff && g > 0 && g <= 0xffff) clean.set(c, g);
  const wide = [...clean.keys()].some((c) => c > 0xfffe);
  const f4 = format4(clean);
  const f12 = wide ? format12(clean) : null;
  const records: [number, number, Uint8Array][] = [
    [0, wide ? 4 : 3, f12 ?? f4],
    [3, 1, f4],
  ];
  if (f12) records.push([3, 10, f12]);
  const w = new Writer();
  w.u16(0);
  w.u16(records.length);
  const offsets: number[] = [];
  for (const r of records) {
    w.u16(r[0]);
    w.u16(r[1]);
    offsets.push(w.length);
    w.u32(0);
  }
  const placed = new Map<Uint8Array, number>();
  records.forEach((r, i) => {
    let at = placed.get(r[2]);
    if (at === undefined) {
      at = w.length;
      w.bytes(r[2]);
      placed.set(r[2], at);
    }
    w.setU32(offsets[i], at);
  });
  return w.done();
}

export interface Os2Options {
  unitsPerEm: number;
  ascender: number;
  descender: number;
  lineGap: number;
  weightClass: number;
  italic: boolean;
  bold: boolean;
  /** Avance moyenne (unités de police). */
  avgCharWidth: number;
  firstChar: number;
  lastChar: number;
  capHeight?: number;
  xHeight?: number;
}

/** Table `OS/2` (version 4) minimale mais cohérente. */
export function buildOs2(o: Os2Options): Uint8Array {
  const w = new Writer();
  const em = o.unitsPerEm;
  w.u16(4);
  w.i16(o.avgCharWidth);
  w.u16(o.weightClass);
  w.u16(5);
  w.u16(0); // fsType : incorporation libre
  w.i16(em * 0.65);
  w.i16(em * 0.6);
  w.i16(0);
  w.i16(em * 0.075);
  w.i16(em * 0.65);
  w.i16(em * 0.6);
  w.i16(0);
  w.i16(em * 0.35);
  w.i16(em * 0.05);
  w.i16(em * 0.26);
  w.i16(0); // sFamilyClass
  for (let i = 0; i < 10; i++) w.u8(0); // panose
  w.u32(1); // ulUnicodeRange1 : latin de base
  w.u32(0);
  w.u32(0);
  w.u32(0);
  w.bytes(new Uint8Array([0x4d, 0x5a, 0x50, 0x46])); // 'MZPF'
  let fsSelection = 0;
  if (o.italic) fsSelection |= 1;
  if (o.bold) fsSelection |= 32;
  if (!o.italic && !o.bold) fsSelection |= 64;
  fsSelection |= 128; // USE_TYPO_METRICS
  w.u16(fsSelection);
  w.u16(Math.min(0xffff, o.firstChar));
  w.u16(Math.min(0xffff, o.lastChar));
  w.i16(o.ascender);
  w.i16(o.descender);
  w.i16(o.lineGap);
  w.u16(Math.max(0, o.ascender));
  w.u16(Math.max(0, -o.descender));
  w.u32(1); // ulCodePageRange1 : Latin 1
  w.u32(0);
  w.i16(o.xHeight ?? em * 0.5);
  w.i16(o.capHeight ?? em * 0.7);
  w.u16(0);
  w.u16(32);
  w.u16(0);
  return w.done();
}

function utf16be(s: string): Uint8Array {
  const out = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) {
    out[i * 2] = s.charCodeAt(i) >> 8;
    out[i * 2 + 1] = s.charCodeAt(i) & 0xff;
  }
  return out;
}

function ascii(s: string): Uint8Array {
  return Uint8Array.from(s, (c) => Math.min(127, c.charCodeAt(0)));
}

/** Table `name` : famille, style, nom complet, version et nom PostScript (Mac et Windows). */
export function buildName(family: string, subfamily: string, psName: string): Uint8Array {
  const names: [number, string][] = [
    [1, family],
    [2, subfamily],
    [3, `${family} ${subfamily}`],
    [4, subfamily === 'Regular' ? family : `${family} ${subfamily}`],
    [5, 'Version 1.0'],
    [6, psName],
  ];
  const records: { platform: number; encoding: number; language: number; id: number; data: Uint8Array }[] = [];
  for (const [id, s] of names) records.push({ platform: 1, encoding: 0, language: 0, id, data: ascii(s) });
  for (const [id, s] of names) records.push({ platform: 3, encoding: 1, language: 0x409, id, data: utf16be(s) });
  const w = new Writer();
  w.u16(0);
  w.u16(records.length);
  w.u16(6 + records.length * 12);
  const strings = new Writer();
  for (const r of records) {
    w.u16(r.platform);
    w.u16(r.encoding);
    w.u16(r.language);
    w.u16(r.id);
    w.u16(r.data.length);
    w.u16(strings.length);
    strings.bytes(r.data);
  }
  w.bytes(strings.done());
  return w.done();
}

/** Table `post` au format 3 (sans noms de glyphes). */
export function buildPost(italicAngle = 0, fixedPitch = false, unitsPerEm = 1000): Uint8Array {
  const w = new Writer();
  w.u32(0x00030000);
  w.u32(Math.round(italicAngle * 65536));
  w.i16(-unitsPerEm * 0.1);
  w.i16(unitsPerEm * 0.05);
  w.u32(fixedPitch ? 1 : 0);
  w.u32(0);
  w.u32(0);
  w.u32(0);
  w.u32(0);
  return w.done();
}

/* ------------------------------------------------------------------ */
/* Reconstruction                                                      */
/* ------------------------------------------------------------------ */

export interface RebuildOptions {
  /** Correspondance Unicode → glyphe à écrire dans la `cmap` (complétée par la `cmap` d'origine). */
  unicodeToGid: Map<number, number>;
  family: string;
  psName: string;
  weightClass: number;
  italic: boolean;
  /** Angle d'italique (degrés, négatif vers la droite). */
  italicAngle?: number;
  fixedPitch?: boolean;
  /** Ignorer la table OS/2 existante (police convertie dont la graisse n'est pas fiable). */
  rebuildOs2?: boolean;
  /** Compléter avec la cmap de la police (non : police convertie par pdf.js, cmap en zone privée). */
  mergeFontCmap?: boolean;
}

export interface RebuiltFont {
  bytes: Uint8Array;
  numGlyphs: number;
  unitsPerEm: number;
  /** Unicode → glyphe effectivement écrit. */
  unicodeToGid: Map<number, number>;
  /** 'OTTO' : contours CFF (FontFile3 /OpenType à l'export). */
  cff: boolean;
}

/** Tables conservées telles quelles (contours, métriques, hinting, bitmaps couleur exclues). */
const KEEP = new Set(['head', 'hhea', 'hmtx', 'maxp', 'loca', 'glyf', 'CFF ', 'CFF2', 'cvt ', 'fpgm', 'prep', 'gasp', 'vhea', 'vmtx']);

/**
 * Recompose une police incorporée en police chargeable par un navigateur et
 * HarfBuzz : tables indispensables vérifiées, `cmap` Unicode reconstruite,
 * `OS/2`, `name` et `post` synthétisées, positionnement (GPOS, kern) retiré.
 * Renvoie null si les contours ou les métriques manquent.
 */
export function rebuildFont(bytes: Uint8Array, o: RebuildOptions): RebuiltFont | null {
  const font = parseSfnt(bytes);
  if (!font) return null;
  const t = font.tables;
  const head = readHead(t.get('head'));
  const hhea = readHhea(t.get('hhea'));
  const numGlyphs = readNumGlyphs(t.get('maxp'));
  if (!head || !hhea || !numGlyphs) return null;
  const cff = t.has('CFF ');
  if (!cff) {
    const loca = t.get('loca');
    const glyf = t.get('glyf');
    if (!loca || !glyf) return null;
    const entry = head.indexToLocFormat === 0 ? 2 : 4;
    if (loca.length < (numGlyphs + 1) * entry) return null;
  }
  const advances = readAdvances(t.get('hmtx'), hhea.numberOfHMetrics, numGlyphs);
  if (!advances) return null;

  // cmap : correspondance du PDF d'abord (fidèle au rendu du document), puis celle de la police.
  const original = readCmap(t.get('cmap'));
  const unicodeToGid = new Map<number, number>();
  for (const [u, g] of o.unicodeToGid) if (g > 0 && g < numGlyphs) unicodeToGid.set(u, g);
  if (o.mergeFontCmap !== false) for (const [u, g] of original.unicode) if (g > 0 && g < numGlyphs && !unicodeToGid.has(u)) unicodeToGid.set(u, g);
  if (!unicodeToGid.size) return null;

  const tables = new Map<string, Uint8Array>();
  for (const [tag, data] of t) if (KEEP.has(tag)) tables.set(tag, data);
  tables.set('cmap', buildCmap(unicodeToGid));
  const codes = [...unicodeToGid.keys()];
  let sum = 0;
  let n = 0;
  for (const g of new Set(unicodeToGid.values())) {
    sum += advances[g] ?? 0;
    n++;
  }
  const existingOs2 = t.get('OS/2');
  const os2Ok = !o.rebuildOs2 && existingOs2 && existingOs2.length >= 78 && new DataView(existingOs2.buffer, existingOs2.byteOffset, existingOs2.byteLength).getUint16(0) <= 5;
  tables.set(
    'OS/2',
    os2Ok
      ? existingOs2
      : buildOs2({
          unitsPerEm: head.unitsPerEm,
          ascender: hhea.ascender,
          descender: hhea.descender,
          lineGap: hhea.lineGap,
          weightClass: o.weightClass,
          italic: o.italic,
          bold: o.weightClass >= 600,
          avgCharWidth: n ? sum / n : head.unitsPerEm / 2,
          firstChar: Math.min(...codes),
          lastChar: Math.max(...codes),
        }),
  );
  tables.set('name', buildName(o.family, o.weightClass >= 600 ? (o.italic ? 'Bold Italic' : 'Bold') : o.italic ? 'Italic' : 'Regular', o.psName));
  tables.set('post', buildPost(o.italicAngle ?? 0, o.fixedPitch ?? false, head.unitsPerEm));
  const flavor = cff ? TAG_OTTO : TAG_TRUETYPE;
  return { bytes: buildSfnt(flavor, tables), numGlyphs, unitsPerEm: head.unitsPerEm, unicodeToGid, cff };
}

/** La police est-elle au format OpenType CFF (étiquette 'OTTO') ? */
export function isCffFont(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0) === TAG_OTTO;
}
