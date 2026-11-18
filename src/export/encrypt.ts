/**
 * Protection du PDF exporté : chiffrement AES-256 (gestionnaire de sécurité
 * standard, révision 6 — ISO 32000-2, § 7.6.4), mot de passe d'ouverture et
 * droits (impression, copie, modification).
 *
 * pdf-lib ne sait pas chiffrer : chaque chaîne et chaque flux des objets du
 * document est chiffré ici, juste avant l'écriture, avec la clé du fichier
 * (AES-256-CBC, vecteur d'initialisation aléatoire en tête). Le document doit
 * ensuite être écrit sans flux d'objets (`useObjectStreams: false`).
 */
import {
  PDFArray,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFStream,
  PDFString,
  type PDFDocument,
  type PDFObject,
  type PDFRef,
} from 'pdf-lib';

export interface PdfPermissions {
  /** Impression (haute qualité comprise). */
  print: boolean;
  /** Copie du texte et des images. */
  copy: boolean;
  /** Modification, annotations, assemblage des pages. */
  modify: boolean;
}

export interface ProtectOptions {
  /** Mot de passe d'ouverture (vide : ouverture libre, droits seuls). */
  userPassword: string;
  /** Mot de passe des droits ; aléatoire s'il est absent. */
  ownerPassword?: string;
  permissions: PdfPermissions;
}

const subtle = () => {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error('Chiffrement indisponible dans ce navigateur (contexte non sécurisé).');
  return s;
};

function random(n: number): Uint8Array {
  const out = new Uint8Array(n);
  globalThis.crypto.getRandomValues(out);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const buf = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

async function digest(algo: 'SHA-256' | 'SHA-384' | 'SHA-512', data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle().digest(algo, buf(data)));
}

/** AES-CBC (clé 128 ou 256 bits) ; sans remplissage si la donnée est un multiple de 16 et `pad` faux. */
async function aesCbc(key: Uint8Array, iv: Uint8Array, data: Uint8Array, pad = true): Promise<Uint8Array> {
  const k = await subtle().importKey('raw', buf(key), { name: 'AES-CBC' }, false, ['encrypt']);
  const out = new Uint8Array(await subtle().encrypt({ name: 'AES-CBC', iv: buf(iv) }, k, buf(data)));
  // WebCrypto ajoute toujours un bloc de remplissage PKCS#7 : retiré si non voulu.
  return pad ? out : out.subarray(0, data.length);
}

/** Mot de passe : UTF-8 tronqué à 127 octets (SASLprep réduit à la normalisation NFKC). */
export function passwordBytes(pw: string): Uint8Array {
  return new TextEncoder().encode(pw.normalize('NFKC')).subarray(0, 127);
}

/** Hachage de la révision 6 (algorithme 2.B). */
export async function hashR6(password: Uint8Array, salt: Uint8Array, udata: Uint8Array): Promise<Uint8Array> {
  let k = await digest('SHA-256', concat(password, salt, udata));
  for (let round = 0; ; round++) {
    const block = concat(password, k, udata);
    const k1 = new Uint8Array(block.length * 64);
    for (let i = 0; i < 64; i++) k1.set(block, i * block.length);
    const e = await aesCbc(k.subarray(0, 16), k.subarray(16, 32), k1, false);
    // Les 16 premiers octets lus comme un entier, modulo 3 : somme des octets modulo 3.
    let sum = 0;
    for (let i = 0; i < 16; i++) sum += e[i];
    const mod = sum % 3;
    k = await digest(mod === 0 ? 'SHA-256' : mod === 1 ? 'SHA-384' : 'SHA-512', e);
    if (round >= 63 && e[e.length - 1] <= round - 31) break;
  }
  return k.subarray(0, 32);
}

/** Valeur /P : droits accordés (bits 3 à 12), bits réservés à 1. */
export function permissionBits(p: PdfPermissions): number {
  let bits = 0xfffff0c0; // bits 7-8 et 13-32
  bits |= 512; // extraction pour l'accessibilité
  bits |= 256; // remplissage des formulaires
  if (p.print) bits |= 4 | 2048;
  if (p.modify) bits |= 8 | 32 | 1024;
  if (p.copy) bits |= 16;
  return bits | 0;
}

export interface SecurityHandler {
  fileKey: Uint8Array;
  encryptDict: Record<string, unknown>;
}

/** Clé du fichier et dictionnaire /Encrypt (U, UE, O, OE, Perms). */
export async function createSecurityHandler(opts: ProtectOptions): Promise<{ fileKey: Uint8Array; entries: { U: Uint8Array; UE: Uint8Array; O: Uint8Array; OE: Uint8Array; Perms: Uint8Array; P: number } }> {
  const fileKey = random(32);
  const user = passwordBytes(opts.userPassword);
  const owner = passwordBytes(opts.ownerPassword ?? Array.from(random(24), (b) => b.toString(36)).join(''));
  const zero = new Uint8Array(16);

  const uvs = random(8);
  const uks = random(8);
  const U = concat(await hashR6(user, uvs, new Uint8Array(0)), uvs, uks);
  const UE = await aesCbc(await hashR6(user, uks, new Uint8Array(0)), zero, fileKey, false);

  const ovs = random(8);
  const oks = random(8);
  const O = concat(await hashR6(owner, ovs, U), ovs, oks);
  const OE = await aesCbc(await hashR6(owner, oks, U), zero, fileKey, false);

  const P = permissionBits(opts.permissions);
  const perms = new Uint8Array(16);
  new DataView(perms.buffer).setInt32(0, P, true);
  perms.set([0xff, 0xff, 0xff, 0xff], 4);
  perms[8] = 'T'.charCodeAt(0); // métadonnées chiffrées
  perms.set([0x61, 0x64, 0x62], 9); // « adb »
  perms.set(random(4), 12);
  // AES-256 ECB d'un seul bloc = CBC à vecteur nul, premier bloc.
  const Perms = (await aesCbc(fileKey, zero, perms, false)).subarray(0, 16);
  return { fileKey, entries: { U, UE, O, OE, Perms, P } };
}

/** Chiffre une donnée (chaîne ou flux) : IV aléatoire suivi du chiffré AES-256-CBC. */
async function encryptData(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const iv = random(16);
  return concat(iv, await aesCbc(key, iv, data));
}

const hex = (u: Uint8Array) => Array.from(u, (b) => b.toString(16).padStart(2, '0')).join('');

/** Chiffre récursivement les chaînes d'un objet direct ; renvoie l'objet à garder. */
async function encryptStrings(obj: PDFObject, key: Uint8Array): Promise<PDFObject> {
  if (obj instanceof PDFString || obj instanceof PDFHexString) {
    return PDFHexString.of(hex(await encryptData(key, obj.asBytes())));
  }
  if (obj instanceof PDFDict) {
    for (const [k, v] of obj.entries()) {
      const next = await encryptStrings(v, key);
      if (next !== v) obj.set(k, next);
    }
    return obj;
  }
  if (obj instanceof PDFArray) {
    for (let i = 0; i < obj.size(); i++) {
      const v = obj.get(i);
      const next = await encryptStrings(v, key);
      if (next !== v) obj.set(i, next);
    }
    return obj;
  }
  return obj;
}

/**
 * Chiffre le document en place et déclare le gestionnaire de sécurité dans
 * la remorque. À écrire ensuite avec `save({ useObjectStreams: false })`.
 */
export async function protectPdf(doc: PDFDocument, opts: ProtectOptions): Promise<void> {
  const ctx = doc.context;
  const { fileKey, entries } = await createSecurityHandler(opts);
  const objects = ctx.enumerateIndirectObjects() as [PDFRef, PDFObject][];
  for (const [ref, obj] of objects) {
    if (obj instanceof PDFStream) {
      // Données encodées (filtres compris) : un flux pdf-lib calculé devient un flux brut chiffré.
      const data = obj.getContents();
      await encryptStrings(obj.dict, fileKey);
      const raw = PDFRawStream.of(obj.dict, await encryptData(fileKey, data));
      ctx.assign(ref, raw);
    } else {
      await encryptStrings(obj, fileKey);
    }
  }
  const encrypt = ctx.obj({
    Filter: 'Standard',
    V: 5,
    R: 6,
    Length: 256,
    CF: { StdCF: { AuthEvent: 'DocOpen', CFM: 'AESV3', Length: 32 } },
    StmF: 'StdCF',
    StrF: 'StdCF',
    EncryptMetadata: true,
  }) as PDFDict;
  encrypt.set(PDFName.of('U'), PDFHexString.of(hex(entries.U)));
  encrypt.set(PDFName.of('UE'), PDFHexString.of(hex(entries.UE)));
  encrypt.set(PDFName.of('O'), PDFHexString.of(hex(entries.O)));
  encrypt.set(PDFName.of('OE'), PDFHexString.of(hex(entries.OE)));
  encrypt.set(PDFName.of('Perms'), PDFHexString.of(hex(entries.Perms)));
  encrypt.set(PDFName.of('P'), PDFNumber.of(entries.P));
  const id = PDFHexString.of(hex(random(16)));
  ctx.trailerInfo.Encrypt = ctx.register(encrypt);
  ctx.trailerInfo.ID = ctx.obj([id, id]);
}
