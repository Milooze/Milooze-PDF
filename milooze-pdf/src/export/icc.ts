/**
 * Générateur de profil ICC v2 « sRGB IEC61966-2.1 » compact (moniteur, RVB → XYZ),
 * requis comme OutputIntent pour l'archivage PDF/A. Primaires adaptées D50
 * (Bradford) et courbe de transfert sRGB tabulée (1024 points).
 */

const D50: [number, number, number] = [0.9642, 1.0, 0.8249];
const RED: [number, number, number] = [0.4360747, 0.2225045, 0.0139322];
const GREEN: [number, number, number] = [0.3850649, 0.7168786, 0.0971045];
const BLUE: [number, number, number] = [0.1430804, 0.0606169, 0.7141733];

class Writer {
  private buf: number[] = [];
  get length() {
    return this.buf.length;
  }
  u8(v: number) {
    this.buf.push(v & 0xff);
  }
  u16(v: number) {
    this.u8(v >> 8);
    this.u8(v);
  }
  u32(v: number) {
    this.u16((v >>> 16) & 0xffff);
    this.u16(v & 0xffff);
  }
  s15f16(v: number) {
    this.u32(Math.round(v * 65536) | 0);
  }
  ascii(s: string) {
    for (let i = 0; i < s.length; i++) this.u8(s.charCodeAt(i));
  }
  pad4() {
    while (this.buf.length % 4) this.u8(0);
  }
  bytes(): Uint8Array {
    return Uint8Array.from(this.buf);
  }
}

function xyzTag(xyz: [number, number, number]): Uint8Array {
  const w = new Writer();
  w.ascii('XYZ ');
  w.u32(0);
  xyz.forEach((v) => w.s15f16(v));
  return w.bytes();
}

function curveTag(points = 1024): Uint8Array {
  const w = new Writer();
  w.ascii('curv');
  w.u32(0);
  w.u32(points);
  for (let i = 0; i < points; i++) {
    const c = i / (points - 1);
    const lin = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    w.u16(Math.round(lin * 65535));
  }
  w.pad4();
  return w.bytes();
}

function textDescTag(text: string): Uint8Array {
  const w = new Writer();
  w.ascii('desc');
  w.u32(0);
  w.u32(text.length + 1);
  w.ascii(text);
  w.u8(0);
  w.u32(0); // langue Unicode
  w.u32(0); // longueur Unicode
  w.u16(0); // code ScriptCode
  w.u8(0); // longueur ScriptCode
  for (let i = 0; i < 67; i++) w.u8(0);
  w.pad4();
  return w.bytes();
}

function textTag(text: string): Uint8Array {
  const w = new Writer();
  w.ascii('text');
  w.u32(0);
  w.ascii(text);
  w.u8(0);
  w.pad4();
  return w.bytes();
}

let cached: Uint8Array | null = null;

export const SRGB_IDENTIFIER = 'sRGB IEC61966-2.1';

export function srgbIccProfile(): Uint8Array {
  if (cached) return cached;
  const trc = curveTag();
  const tags: [string, Uint8Array][] = [
    ['desc', textDescTag(SRGB_IDENTIFIER)],
    ['cprt', textTag('No copyright, use freely')],
    ['wtpt', xyzTag(D50)],
    ['rXYZ', xyzTag(RED)],
    ['gXYZ', xyzTag(GREEN)],
    ['bXYZ', xyzTag(BLUE)],
    ['rTRC', trc],
    ['gTRC', trc],
    ['bTRC', trc],
  ];
  // Les trois courbes partagent les mêmes données.
  const unique: Uint8Array[] = [];
  const offsets = new Map<Uint8Array, number>();
  const headerSize = 128;
  const tableSize = 4 + tags.length * 12;
  let offset = headerSize + tableSize;
  for (const [, data] of tags) {
    if (offsets.has(data)) continue;
    offsets.set(data, offset);
    unique.push(data);
    offset += data.length;
  }
  const total = offset;
  const w = new Writer();
  w.u32(total);
  w.u32(0); // CMM
  w.u32(0x02100000); // version 2.1
  w.ascii('mntr');
  w.ascii('RGB ');
  w.ascii('XYZ ');
  const d = new Date();
  [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()].forEach((v) => w.u16(v));
  w.ascii('acsp');
  w.u32(0); // plateforme
  w.u32(0); // drapeaux
  w.u32(0); // fabricant
  w.u32(0); // modèle
  w.u32(0);
  w.u32(0); // attributs
  w.u32(0); // intention de rendu : perceptuelle
  D50.forEach((v) => w.s15f16(v));
  w.u32(0); // créateur
  for (let i = 0; i < 16; i++) w.u8(0); // identifiant
  for (let i = 0; i < 28; i++) w.u8(0); // réservé
  w.u32(tags.length);
  for (const [sig, data] of tags) {
    w.ascii(sig);
    w.u32(offsets.get(data)!);
    w.u32(data.length);
  }
  const out = new Uint8Array(total);
  out.set(w.bytes(), 0);
  for (const data of unique) out.set(data, offsets.get(data)!);
  cached = out;
  return out;
}
