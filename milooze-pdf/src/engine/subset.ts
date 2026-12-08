/**
 * Sous-ensemble de polices TrueType via HarfBuzz (hb-subset, WebAssembly).
 *
 * Le sous-ensemble de fontkit produit des polices corrompues pour certaines
 * familles (Inter, Carlito) ; HarfBuzz est la référence industrielle. À
 * l'export, les identifiants de glyphes de la police complète sont conservés
 * (le texte a été mis en forme avec elle) : les glyphes inutilisés deviennent
 * vides.
 */
import wasmUrl from 'harfbuzzjs/dist/harfbuzz-subset.wasm?url';

interface HbExports {
  memory: WebAssembly.Memory;
  malloc(size: number): number;
  free(ptr: number): void;
  hb_blob_create(data: number, length: number, mode: number, userData: number, destroy: number): number;
  hb_blob_destroy(blob: number): void;
  hb_blob_get_data(blob: number, lengthPtr: number): number;
  hb_blob_get_length(blob: number): number;
  hb_face_create(blob: number, index: number): number;
  hb_face_destroy(face: number): void;
  hb_face_reference_blob(face: number): number;
  hb_set_add(set: number, codepoint: number): void;
  hb_subset_input_create_or_fail(): number;
  hb_subset_input_destroy(input: number): void;
  hb_subset_input_unicode_set(input: number): number;
  hb_subset_input_glyph_set(input: number): number;
  hb_subset_input_set_flags(input: number, flags: number): void;
  hb_subset_or_fail(face: number, input: number): number;
}

const HB_MEMORY_MODE_WRITABLE = 2;
const HB_SUBSET_FLAGS_NO_HINTING = 0x1;
const HB_SUBSET_FLAGS_RETAIN_GIDS = 0x2;

export interface SubsetOptions {
  /** Glyphes à conserver en plus de ceux des points de code. */
  glyphs?: Iterable<number>;
  /**
   * Conserve les identifiants de glyphes de la police complète (les glyphes
   * retirés deviennent vides) : indispensable quand le texte a été mis en
   * forme avec la police complète.
   */
  retainGids?: boolean;
}

let instance: Promise<HbExports> | null = null;

let wasmLoader: () => Promise<ArrayBuffer | Uint8Array> = () =>
  fetch(wasmUrl).then((res) => {
    if (!res.ok) throw new Error(`Module de sous-ensemble introuvable (${res.status})`);
    return res.arrayBuffer();
  });

/** Remplace le chargement du module wasm (tests sous Node). */
export function setSubsetWasmLoader(loader: () => Promise<ArrayBuffer | Uint8Array>): void {
  wasmLoader = loader;
  instance = null;
}

function loadHarfBuzz(): Promise<HbExports> {
  if (!instance) {
    instance = wasmLoader()
      .then((bytes) => WebAssembly.instantiate(bytes as BufferSource, {}))
      .then((result) => result.instance.exports as unknown as HbExports);
    instance.catch(() => {
      instance = null;
    });
  }
  return instance;
}

function tableChecksum(bytes: Uint8Array, offset: number, length: number): number {
  let sum = 0;
  const padded = (length + 3) & ~3;
  for (let i = 0; i < padded; i += 4) {
    const pos = offset + i;
    let word = 0;
    for (let k = 0; k < 4; k++) word = (word << 8) | (pos + k < offset + length ? bytes[pos + k] : 0);
    sum = (sum + (word >>> 0)) >>> 0;
  }
  return sum;
}

/**
 * Ajoute des octets nuls en fin de table `glyf`. fontkit lit l'en-tête d'un
 * glyphe même lorsqu'il est vide : si le dernier glyphe est vide (espace), la
 * lecture déborde de la table. Le remplissage final est autorisé par la norme
 * (la table `loca` reste inchangée).
 */
export function padGlyfTable(font: Uint8Array, pad = 16): Uint8Array {
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const numTables = view.getUint16(4);
  const entries = Array.from({ length: numTables }, (_, i) => {
    const at = 12 + i * 16;
    return {
      at,
      tag: String.fromCharCode(font[at], font[at + 1], font[at + 2], font[at + 3]),
      checksum: view.getUint32(at + 4),
      offset: view.getUint32(at + 8),
      length: view.getUint32(at + 12),
    };
  });
  if (!entries.some((e) => e.tag === 'glyf')) return font;
  const headerSize = 12 + numTables * 16;
  const physical = [...entries].sort((a, b) => a.offset - b.offset);
  let size = headerSize;
  for (const e of physical) size += ((e.length + (e.tag === 'glyf' ? pad : 0) + 3) & ~3);
  const out = new Uint8Array(size);
  const outView = new DataView(out.buffer);
  out.set(font.subarray(0, headerSize), 0);
  let cursor = headerSize;
  for (const e of physical) {
    const length = e.length + (e.tag === 'glyf' ? pad : 0);
    out.set(font.subarray(e.offset, e.offset + e.length), cursor);
    outView.setUint32(e.at + 8, cursor);
    outView.setUint32(e.at + 12, length);
    if (e.tag === 'glyf') outView.setUint32(e.at + 4, tableChecksum(out, cursor, length));
    cursor += (length + 3) & ~3;
  }
  return out;
}

/** Réduit une police aux points de code donnés (plus les glyphes atteignables par GSUB). */
export async function subsetFont(font: ArrayBuffer | Uint8Array, codepoints: Iterable<number>, options: SubsetOptions = {}): Promise<Uint8Array> {
  const hb = await loadHarfBuzz();
  const bytes = font instanceof Uint8Array ? font : new Uint8Array(font);
  const fontPtr = hb.malloc(bytes.byteLength);
  if (!fontPtr) throw new Error('Mémoire insuffisante pour le sous-ensemble');
  new Uint8Array(hb.memory.buffer).set(bytes, fontPtr);
  const blob = hb.hb_blob_create(fontPtr, bytes.byteLength, HB_MEMORY_MODE_WRITABLE, 0, 0);
  const face = hb.hb_face_create(blob, 0);
  hb.hb_blob_destroy(blob);
  const input = hb.hb_subset_input_create_or_fail();
  try {
    if (!input) throw new Error('Initialisation du sous-ensemble impossible');
    hb.hb_subset_input_set_flags(input, HB_SUBSET_FLAGS_NO_HINTING | (options.retainGids ? HB_SUBSET_FLAGS_RETAIN_GIDS : 0));
    const set = hb.hb_subset_input_unicode_set(input);
    for (const cp of codepoints) hb.hb_set_add(set, cp);
    if (options.glyphs) {
      const gset = hb.hb_subset_input_glyph_set(input);
      for (const gid of options.glyphs) hb.hb_set_add(gset, gid);
    }
    const subsetFace = hb.hb_subset_or_fail(face, input);
    if (!subsetFace) throw new Error('Échec du sous-ensemble de police');
    const result = hb.hb_face_reference_blob(subsetFace);
    const offset = hb.hb_blob_get_data(result, 0);
    const length = hb.hb_blob_get_length(result);
    const out = new Uint8Array(hb.memory.buffer).slice(offset, offset + length);
    hb.hb_blob_destroy(result);
    hb.hb_face_destroy(subsetFace);
    if (!length) throw new Error('Sous-ensemble vide');
    return padGlyfTable(out);
  } finally {
    if (input) hb.hb_subset_input_destroy(input);
    hb.hb_face_destroy(face);
    hb.free(fontPtr);
  }
}
