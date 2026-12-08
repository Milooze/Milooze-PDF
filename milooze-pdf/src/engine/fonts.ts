/**
 * Catalogue des polices de document. Les mêmes fichiers TrueType servent :
 *  - à l'aperçu (FontFace enregistrées dans le document, chargées à la demande) ;
 *  - à la mise en forme et à la mesure du texte (HarfBuzz) ;
 *  - à l'incorporation dans le PDF exporté (sous-ensemble HarfBuzz).
 * Plusieurs familles sont métriquement compatibles avec les polices les plus
 * fréquentes des PDF générés (Arial/Helvetica, Times, Courier, Calibri,
 * Cambria) : un texte corrigé garde la même chasse que l'original.
 */
import type { BuiltinFontFamilyId, FontFamilyId, FontWeight, PdfFontFamilyId, TextStyle } from '@/state/types';
import { createHbFont, getHbFont, type HbFont } from './typo/harfbuzz';

import inter_400 from '@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf?url';
import inter_400i from '@expo-google-fonts/inter/400Regular_Italic/Inter_400Regular_Italic.ttf?url';
import inter_500 from '@expo-google-fonts/inter/500Medium/Inter_500Medium.ttf?url';
import inter_500i from '@expo-google-fonts/inter/500Medium_Italic/Inter_500Medium_Italic.ttf?url';
import inter_600 from '@expo-google-fonts/inter/600SemiBold/Inter_600SemiBold.ttf?url';
import inter_600i from '@expo-google-fonts/inter/600SemiBold_Italic/Inter_600SemiBold_Italic.ttf?url';
import inter_700 from '@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf?url';
import inter_700i from '@expo-google-fonts/inter/700Bold_Italic/Inter_700Bold_Italic.ttf?url';
import arimo_400 from '@expo-google-fonts/arimo/400Regular/Arimo_400Regular.ttf?url';
import arimo_400i from '@expo-google-fonts/arimo/400Regular_Italic/Arimo_400Regular_Italic.ttf?url';
import arimo_500 from '@expo-google-fonts/arimo/500Medium/Arimo_500Medium.ttf?url';
import arimo_500i from '@expo-google-fonts/arimo/500Medium_Italic/Arimo_500Medium_Italic.ttf?url';
import arimo_600 from '@expo-google-fonts/arimo/600SemiBold/Arimo_600SemiBold.ttf?url';
import arimo_600i from '@expo-google-fonts/arimo/600SemiBold_Italic/Arimo_600SemiBold_Italic.ttf?url';
import arimo_700 from '@expo-google-fonts/arimo/700Bold/Arimo_700Bold.ttf?url';
import arimo_700i from '@expo-google-fonts/arimo/700Bold_Italic/Arimo_700Bold_Italic.ttf?url';
import carlito_400 from '@expo-google-fonts/carlito/400Regular/Carlito_400Regular.ttf?url';
import carlito_400i from '@expo-google-fonts/carlito/400Regular_Italic/Carlito_400Regular_Italic.ttf?url';
import carlito_700 from '@expo-google-fonts/carlito/700Bold/Carlito_700Bold.ttf?url';
import carlito_700i from '@expo-google-fonts/carlito/700Bold_Italic/Carlito_700Bold_Italic.ttf?url';
import roboto_400 from '@expo-google-fonts/roboto/400Regular/Roboto_400Regular.ttf?url';
import roboto_400i from '@expo-google-fonts/roboto/400Regular_Italic/Roboto_400Regular_Italic.ttf?url';
import roboto_500 from '@expo-google-fonts/roboto/500Medium/Roboto_500Medium.ttf?url';
import roboto_500i from '@expo-google-fonts/roboto/500Medium_Italic/Roboto_500Medium_Italic.ttf?url';
import roboto_700 from '@expo-google-fonts/roboto/700Bold/Roboto_700Bold.ttf?url';
import roboto_700i from '@expo-google-fonts/roboto/700Bold_Italic/Roboto_700Bold_Italic.ttf?url';
import open_sans_400 from '@expo-google-fonts/open-sans/400Regular/OpenSans_400Regular.ttf?url';
import open_sans_400i from '@expo-google-fonts/open-sans/400Regular_Italic/OpenSans_400Regular_Italic.ttf?url';
import open_sans_500 from '@expo-google-fonts/open-sans/500Medium/OpenSans_500Medium.ttf?url';
import open_sans_500i from '@expo-google-fonts/open-sans/500Medium_Italic/OpenSans_500Medium_Italic.ttf?url';
import open_sans_600 from '@expo-google-fonts/open-sans/600SemiBold/OpenSans_600SemiBold.ttf?url';
import open_sans_600i from '@expo-google-fonts/open-sans/600SemiBold_Italic/OpenSans_600SemiBold_Italic.ttf?url';
import open_sans_700 from '@expo-google-fonts/open-sans/700Bold/OpenSans_700Bold.ttf?url';
import open_sans_700i from '@expo-google-fonts/open-sans/700Bold_Italic/OpenSans_700Bold_Italic.ttf?url';
import lato_400 from '@expo-google-fonts/lato/400Regular/Lato_400Regular.ttf?url';
import lato_400i from '@expo-google-fonts/lato/400Regular_Italic/Lato_400Regular_Italic.ttf?url';
import lato_700 from '@expo-google-fonts/lato/700Bold/Lato_700Bold.ttf?url';
import lato_700i from '@expo-google-fonts/lato/700Bold_Italic/Lato_700Bold_Italic.ttf?url';
import tinos_400 from '@expo-google-fonts/tinos/400Regular/Tinos_400Regular.ttf?url';
import tinos_400i from '@expo-google-fonts/tinos/400Regular_Italic/Tinos_400Regular_Italic.ttf?url';
import tinos_700 from '@expo-google-fonts/tinos/700Bold/Tinos_700Bold.ttf?url';
import tinos_700i from '@expo-google-fonts/tinos/700Bold_Italic/Tinos_700Bold_Italic.ttf?url';
import caladea_400 from '@expo-google-fonts/caladea/400Regular/Caladea_400Regular.ttf?url';
import caladea_400i from '@expo-google-fonts/caladea/400Regular_Italic/Caladea_400Regular_Italic.ttf?url';
import caladea_700 from '@expo-google-fonts/caladea/700Bold/Caladea_700Bold.ttf?url';
import caladea_700i from '@expo-google-fonts/caladea/700Bold_Italic/Caladea_700Bold_Italic.ttf?url';
import source_serif_400 from '@expo-google-fonts/source-serif-4/400Regular/SourceSerif4_400Regular.ttf?url';
import source_serif_400i from '@expo-google-fonts/source-serif-4/400Regular_Italic/SourceSerif4_400Regular_Italic.ttf?url';
import source_serif_600 from '@expo-google-fonts/source-serif-4/600SemiBold/SourceSerif4_600SemiBold.ttf?url';
import source_serif_600i from '@expo-google-fonts/source-serif-4/600SemiBold_Italic/SourceSerif4_600SemiBold_Italic.ttf?url';
import source_serif_700 from '@expo-google-fonts/source-serif-4/700Bold/SourceSerif4_700Bold.ttf?url';
import source_serif_700i from '@expo-google-fonts/source-serif-4/700Bold_Italic/SourceSerif4_700Bold_Italic.ttf?url';
import cousine_400 from '@expo-google-fonts/cousine/400Regular/Cousine_400Regular.ttf?url';
import cousine_400i from '@expo-google-fonts/cousine/400Regular_Italic/Cousine_400Regular_Italic.ttf?url';
import cousine_700 from '@expo-google-fonts/cousine/700Bold/Cousine_700Bold.ttf?url';
import cousine_700i from '@expo-google-fonts/cousine/700Bold_Italic/Cousine_700Bold_Italic.ttf?url';
import jetbrains_mono_400 from '@expo-google-fonts/jetbrains-mono/400Regular/JetBrainsMono_400Regular.ttf?url';
import jetbrains_mono_400i from '@expo-google-fonts/jetbrains-mono/400Regular_Italic/JetBrainsMono_400Regular_Italic.ttf?url';
import jetbrains_mono_500 from '@expo-google-fonts/jetbrains-mono/500Medium/JetBrainsMono_500Medium.ttf?url';
import jetbrains_mono_500i from '@expo-google-fonts/jetbrains-mono/500Medium_Italic/JetBrainsMono_500Medium_Italic.ttf?url';
import jetbrains_mono_700 from '@expo-google-fonts/jetbrains-mono/700Bold/JetBrainsMono_700Bold.ttf?url';
import jetbrains_mono_700i from '@expo-google-fonts/jetbrains-mono/700Bold_Italic/JetBrainsMono_700Bold_Italic.ttf?url';

export interface FontVariant {
  weight: FontWeight;
  italic: boolean;
  url: string;
}

export interface FontFamilyDef {
  id: FontFamilyId;
  label: string;
  /** Nom de famille CSS interne (évite toute collision avec les polices système). */
  css: string;
  category: 'sans' | 'serif' | 'mono';
  hint: string;
  /** Préfixe du nom PostScript incorporé dans le PDF. */
  psName: string;
  variants: FontVariant[];
  /** Police incorporée d'un PDF source (famille dynamique), absent pour les familles livrées. */
  embedded?: EmbeddedFontInfo;
}

export interface EmbeddedFontInfo {
  /** Programme sfnt recomposé (voir `typo/sfnt.ts`). */
  bytes: Uint8Array;
  /** Famille livrée métriquement la plus proche : caractères absents du sous-ensemble. */
  fallback: BuiltinFontFamilyId;
  /** Caractères dont la correspondance vient du PDF lui-même. */
  mapped: number;
  /** Contours CFF ('OTTO') : FontFile3 /OpenType à l'export. */
  cff: boolean;
}

export type EmbeddedFamily = FontFamilyDef & { embedded: EmbeddedFontInfo };

const v = (weight: FontWeight, italic: boolean, url: string): FontVariant => ({ weight, italic, url });

export const FONT_FAMILIES: FontFamilyDef[] = [
  {
    id: 'inter',
    label: 'Inter',
    css: 'MZ Inter',
    category: 'sans',
    hint: 'Sans-serif neutre, très lisible à l’écran',
    psName: 'Inter',
    variants: [v(400, false, inter_400), v(400, true, inter_400i), v(500, false, inter_500), v(500, true, inter_500i), v(600, false, inter_600), v(600, true, inter_600i), v(700, false, inter_700), v(700, true, inter_700i)],
  },
  {
    id: 'arimo',
    label: 'Arimo',
    css: 'MZ Arimo',
    category: 'sans',
    hint: 'Métriques identiques à Arial / Helvetica',
    psName: 'Arimo',
    variants: [v(400, false, arimo_400), v(400, true, arimo_400i), v(500, false, arimo_500), v(500, true, arimo_500i), v(600, false, arimo_600), v(600, true, arimo_600i), v(700, false, arimo_700), v(700, true, arimo_700i)],
  },
  {
    id: 'carlito',
    label: 'Carlito',
    css: 'MZ Carlito',
    category: 'sans',
    hint: 'Métriques identiques à Calibri (documents Word)',
    psName: 'Carlito',
    variants: [v(400, false, carlito_400), v(400, true, carlito_400i), v(700, false, carlito_700), v(700, true, carlito_700i)],
  },
  {
    id: 'roboto',
    label: 'Roboto',
    css: 'MZ Roboto',
    category: 'sans',
    hint: 'Sans-serif géométrique (Google Docs, Android)',
    psName: 'Roboto',
    variants: [v(400, false, roboto_400), v(400, true, roboto_400i), v(500, false, roboto_500), v(500, true, roboto_500i), v(700, false, roboto_700), v(700, true, roboto_700i)],
  },
  {
    id: 'open-sans',
    label: 'Open Sans',
    css: 'MZ Open Sans',
    category: 'sans',
    hint: 'Sans-serif humaniste très répandue',
    psName: 'OpenSans',
    variants: [v(400, false, open_sans_400), v(400, true, open_sans_400i), v(500, false, open_sans_500), v(500, true, open_sans_500i), v(600, false, open_sans_600), v(600, true, open_sans_600i), v(700, false, open_sans_700), v(700, true, open_sans_700i)],
  },
  {
    id: 'lato',
    label: 'Lato',
    css: 'MZ Lato',
    category: 'sans',
    hint: 'Sans-serif chaleureuse (présentations, web)',
    psName: 'Lato',
    variants: [v(400, false, lato_400), v(400, true, lato_400i), v(700, false, lato_700), v(700, true, lato_700i)],
  },
  {
    id: 'tinos',
    label: 'Tinos',
    css: 'MZ Tinos',
    category: 'serif',
    hint: 'Métriques identiques à Times New Roman',
    psName: 'Tinos',
    variants: [v(400, false, tinos_400), v(400, true, tinos_400i), v(700, false, tinos_700), v(700, true, tinos_700i)],
  },
  {
    id: 'caladea',
    label: 'Caladea',
    css: 'MZ Caladea',
    category: 'serif',
    hint: 'Métriques identiques à Cambria',
    psName: 'Caladea',
    variants: [v(400, false, caladea_400), v(400, true, caladea_400i), v(700, false, caladea_700), v(700, true, caladea_700i)],
  },
  {
    id: 'source-serif',
    label: 'Source Serif 4',
    css: 'MZ Source Serif 4',
    category: 'serif',
    hint: 'Serif éditorial pour rapports et courriers',
    psName: 'SourceSerif4',
    variants: [v(400, false, source_serif_400), v(400, true, source_serif_400i), v(600, false, source_serif_600), v(600, true, source_serif_600i), v(700, false, source_serif_700), v(700, true, source_serif_700i)],
  },
  {
    id: 'cousine',
    label: 'Cousine',
    css: 'MZ Cousine',
    category: 'mono',
    hint: 'Métriques identiques à Courier New',
    psName: 'Cousine',
    variants: [v(400, false, cousine_400), v(400, true, cousine_400i), v(700, false, cousine_700), v(700, true, cousine_700i)],
  },
  {
    id: 'jetbrains-mono',
    label: 'JetBrains Mono',
    css: 'MZ JetBrains Mono',
    category: 'mono',
    hint: 'Chasse fixe pour code et données',
    psName: 'JetBrainsMono',
    variants: [v(400, false, jetbrains_mono_400), v(400, true, jetbrains_mono_400i), v(500, false, jetbrains_mono_500), v(500, true, jetbrains_mono_500i), v(700, false, jetbrains_mono_700), v(700, true, jetbrains_mono_700i)],
  },
];

const FAMILY_BY_ID = new Map(FONT_FAMILIES.map((f) => [f.id, f]));

/* ------------------------------------------------------------------ */
/* Polices incorporées (familles dynamiques)                           */
/* ------------------------------------------------------------------ */

const embeddedFamilies = new Map<string, EmbeddedFamily>();
/** Familles incorporées dont le navigateur a refusé la police (repli définitif). */
const brokenEmbedded = new Set<string>();

export function isPdfFamily(id: string): id is PdfFontFamilyId {
  return id.startsWith('pdf:');
}

/** Décompose `pdf:<source>:<objet>:<repli>`. */
export function parsePdfFamilyId(id: string): { sourceId: string; ref: string; fallback: BuiltinFontFamilyId } | null {
  if (!isPdfFamily(id)) return null;
  const parts = id.slice(4).split(':');
  if (parts.length < 3) return null;
  const fallbackRaw = parts.pop()!;
  const ref = parts.pop()!;
  const sourceId = parts.join(':');
  const fallback = (FAMILY_BY_ID.has(fallbackRaw as FontFamilyId) ? fallbackRaw : 'inter') as BuiltinFontFamilyId;
  if (!sourceId || !ref) return null;
  return { sourceId, ref, fallback };
}

function cssNameFor(id: string): string {
  return `MZ PDF ${id.slice(4).replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

/** Famille connue par son seul identifiant (police pas encore chargée, ou source fermée). */
function placeholderFamily(id: PdfFontFamilyId): FontFamilyDef {
  const fallback = FAMILY_BY_ID.get(parsePdfFamilyId(id)?.fallback ?? 'inter') ?? FONT_FAMILIES[0];
  return {
    id,
    label: 'Police du PDF',
    css: cssNameFor(id),
    category: fallback.category,
    hint: 'Police incorporée dans le PDF d’origine',
    psName: 'PdfFont',
    variants: [v(400, false, '')],
  };
}

export function getFamily(id: FontFamilyId): FontFamilyDef {
  return FAMILY_BY_ID.get(id) ?? embeddedFamilies.get(id) ?? (isPdfFamily(id) ? placeholderFamily(id) : FONT_FAMILIES[0]);
}

/** Famille incorporée enregistrée (null tant que la police n'est pas chargée). */
export function embeddedFamily(id: string): EmbeddedFamily | null {
  return embeddedFamilies.get(id) ?? null;
}

/** La police incorporée est-elle utilisable à l'écran (chargée par le navigateur) ? */
export function embeddedUsable(id: string): boolean {
  return embeddedFamilies.has(id) && !brokenEmbedded.has(id);
}

/**
 * Enregistre une police incorporée recomposée : famille dynamique, FontFace
 * (aperçu et éditeur) et police HarfBuzz (mesure, export) à la demande.
 */
export function registerEmbeddedFamily(
  id: PdfFontFamilyId,
  font: { label: string; bytes: Uint8Array; weight: FontWeight; italic: boolean; mono: boolean; cff: boolean; mapped: number },
): EmbeddedFamily {
  const existing = embeddedFamilies.get(id);
  if (existing) return existing;
  const fallback = parsePdfFamilyId(id)?.fallback ?? 'inter';
  const fallbackDef = FAMILY_BY_ID.get(fallback) ?? FONT_FAMILIES[0];
  const def: EmbeddedFamily = {
    id,
    label: font.label,
    css: cssNameFor(id),
    category: font.mono ? 'mono' : fallbackDef.category,
    hint: `Police incorporée dans le PDF (${font.label}) : glyphes d’origine, ${fallbackDef.label} pour les caractères absents`,
    psName: (font.label.replace(/[^A-Za-z0-9]/g, '') || 'EmbeddedFont').slice(0, 40),
    variants: [v(font.weight, font.italic, '')],
    embedded: { bytes: font.bytes, fallback, mapped: font.mapped, cff: font.cff },
  };
  embeddedFamilies.set(id, def);
  const key = variantKey(id, font.weight, font.italic);
  if (typeof document !== 'undefined' && 'fonts' in document && typeof FontFace !== 'undefined' && !faceCache.has(key)) {
    const buffer = font.bytes.buffer.slice(font.bytes.byteOffset, font.bytes.byteOffset + font.bytes.byteLength) as ArrayBuffer;
    const face = new FontFace(def.css, buffer, { weight: String(font.weight), style: font.italic ? 'italic' : 'normal', display: 'block' });
    faceCache.set(key, face);
    document.fonts.add(face);
  }
  return def;
}

export function weightsFor(id: FontFamilyId): FontWeight[] {
  return [...new Set(getFamily(id).variants.map((x) => x.weight))].sort((a, b) => a - b);
}

export function hasItalic(id: FontFamilyId, weight: FontWeight): boolean {
  return getFamily(id).variants.some((x) => x.italic && x.weight === resolveVariant(id, weight, false).weight);
}

/** Variante disponible la plus proche (graisse la plus proche, italique si possible). */
export function resolveVariant(id: FontFamilyId, weight: number, italic: boolean): FontVariant {
  const fam = getFamily(id);
  const byDistance = (a: FontVariant, b: FontVariant) => Math.abs(a.weight - weight) - Math.abs(b.weight - weight);
  const sameStyle = fam.variants.filter((x) => x.italic === italic).sort(byDistance);
  if (sameStyle.length) return sameStyle[0];
  return [...fam.variants].sort(byDistance)[0];
}

export function nearestWeight(id: FontFamilyId, weight: number): FontWeight {
  const weights = weightsFor(id);
  return weights.reduce((best, w) => (Math.abs(w - weight) < Math.abs(best - weight) ? w : best), weights[0]);
}

export function cssFontStack(id: FontFamilyId): string {
  const fam = getFamily(id);
  const generic = fam.category === 'serif' ? 'serif' : fam.category === 'mono' ? 'monospace' : 'sans-serif';
  if (isPdfFamily(id)) {
    // Caractères absents du sous-ensemble incorporé : police de repli.
    const fallback = FAMILY_BY_ID.get(parsePdfFamilyId(id)?.fallback ?? 'inter') ?? FONT_FAMILIES[0];
    return `"${fam.css}", "${fallback.css}", ${generic}`;
  }
  return `"${fam.css}", ${generic}`;
}

/* ------------------------------------------------------------------ */
/* Chargement                                                          */
/* ------------------------------------------------------------------ */

const faceCache = new Map<string, FontFace>();
const loadCache = new Map<string, Promise<void>>();
const bytesCache = new Map<string, Promise<ArrayBuffer>>();
const loadedKeys = new Set<string>();
const listeners = new Set<() => void>();

export function variantKey(id: FontFamilyId, weight: number, italic: boolean): string {
  // Une police incorporée n'a qu'une variante : clé stable avant et après son chargement.
  if (isPdfFamily(id)) return id;
  const variant = resolveVariant(id, weight, italic);
  return `${id}:${variant.weight}:${variant.italic ? 'i' : 'n'}`;
}

/** Enregistre toutes les FontFace (sans les télécharger). */
export function registerDocumentFonts(): void {
  if (typeof document === 'undefined' || !('fonts' in document)) return;
  for (const fam of FONT_FAMILIES) {
    for (const variant of fam.variants) {
      const key = variantKey(fam.id, variant.weight, variant.italic);
      if (faceCache.has(key)) continue;
      const face = new FontFace(fam.css, `url(${JSON.stringify(variant.url)}) format("truetype")`, {
        weight: String(variant.weight),
        style: variant.italic ? 'italic' : 'normal',
        display: 'block',
      });
      faceCache.set(key, face);
      document.fonts.add(face);
    }
  }
}

export function isFontLoaded(id: FontFamilyId, weight: number, italic: boolean): boolean {
  return loadedKeys.has(variantKey(id, weight, italic));
}

/** Charge (si besoin) la police incorporée d'une famille `pdf:` ; null si inexploitable. */
export async function ensureEmbeddedFamily(id: FontFamilyId): Promise<EmbeddedFamily | null> {
  if (!isPdfFamily(id)) return null;
  const known = embeddedFamilies.get(id);
  if (known) return known;
  // Import différé : le module lit le PDF source (pdf-lib), inutile au reste du catalogue.
  const { loadEmbeddedFamily } = await import('./pdfFonts');
  return loadEmbeddedFamily(id);
}

/** Octets TrueType d'une variante. */
export function getFontBytes(id: FontFamilyId, weight: number, italic: boolean): Promise<ArrayBuffer> {
  if (isPdfFamily(id)) {
    return ensureEmbeddedFamily(id).then((fam) => {
      if (!fam) throw new Error('Police incorporée indisponible');
      const b = fam.embedded.bytes;
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    });
  }
  const variant = resolveVariant(id, weight, italic);
  const cached = bytesCache.get(variant.url);
  if (cached) return cached;
  const promise = fetch(variant.url).then((res) => {
    if (!res.ok) throw new Error(`Téléchargement de la police impossible (${res.status})`);
    return res.arrayBuffer();
  });
  promise.catch(() => bytesCache.delete(variant.url));
  bytesCache.set(variant.url, promise);
  return promise;
}

/** Police HarfBuzz (mise en forme, mesure, incorporation) d'une variante. */
export async function ensureHbFont(id: FontFamilyId, weight: number, italic: boolean): Promise<HbFont> {
  const key = variantKey(id, weight, italic);
  const existing = getHbFont(key);
  if (existing) return existing;
  const bytes = new Uint8Array(await getFontBytes(id, weight, italic));
  return createHbFont(key, bytes);
}

export function hbFontFor(style: Pick<TextStyle, 'fontFamily' | 'fontWeight' | 'italic'>): HbFont | undefined {
  return getHbFont(variantKey(style.fontFamily, style.fontWeight, style.italic));
}

/** Charge la police pour l'aperçu (FontFace) et pour la mise en forme (HarfBuzz). */
export function ensureFontLoaded(id: FontFamilyId, weight: number, italic: boolean): Promise<void> {
  registerDocumentFonts();
  const key = variantKey(id, weight, italic);
  const cached = loadCache.get(key);
  if (cached) return cached;
  let promise: Promise<void>;
  if (isPdfFamily(id)) {
    // Police incorporée : extraction, puis FontFace avant HarfBuzz, pour ne
    // jamais mesurer avec une police que l'écran ne peut pas afficher.
    promise = ensureEmbeddedFamily(id).then(async (fam) => {
      if (!fam || brokenEmbedded.has(id)) throw new Error('police incorporée inexploitable');
      const face = faceCache.get(key);
      if (face) {
        try {
          await face.load();
        } catch (err) {
          brokenEmbedded.add(id);
          throw err;
        }
      }
      await createHbFont(key, fam.embedded.bytes);
    });
  } else {
    const face = faceCache.get(key);
    promise = Promise.all([face ? face.load() : Promise.resolve(), ensureHbFont(id, weight, italic)]).then(() => undefined);
  }
  promise = promise
    .then(() => {
      loadedKeys.add(key);
      listeners.forEach((l) => l());
    })
    .catch((err) => {
      loadCache.delete(key);
      throw new Error(`Police « ${getFamily(id).label} » indisponible : ${err instanceof Error ? err.message : String(err)}`);
    });
  loadCache.set(key, promise);
  return promise;
}

export function onFontLoaded(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/* ------------------------------------------------------------------ */
/* Reconnaissance des polices d'un PDF                                 */
/* ------------------------------------------------------------------ */

const NAME_RULES: [RegExp, BuiltinFontFamilyId][] = [
  [/calibri|carlito/, 'carlito'],
  [/cambria|caladea/, 'caladea'],
  [/couriernew|courier|cousine|liberationmono|nimbusmono/, 'cousine'],
  [/times|tinos|liberationserif|nimbusroman|timesnewroman/, 'tinos'],
  [/arial|helvetica|arimo|liberationsans|nimbussans|freesans/, 'arimo'],
  [/roboto/, 'roboto'],
  [/opensans|open sans/, 'open-sans'],
  [/lato/, 'lato'],
  [/jetbrains|consol|menlo|monaco|sourcecodepro|firacode|dejavusansmono|code/, 'jetbrains-mono'],
  [/georgia|garamond|minion|palatino|book|merriweather|lora|baskerville|caslon|charter|serif|cormorant|playfair/, 'source-serif'],
  [/inter|segoe|outfit|instrument|noto ?sans|dejavusans|sfpro|helveticaneue|montserrat|poppins|sourcesans|ibmplexsans|nunito/, 'inter'],
];

/**
 * Devine la famille et le style d'une police PDF à partir de son nom
 * (« ABCDEF+Calibri-BoldItalic », « TimesNewRomanPSMT »…).
 */
export function guessFontFromPdfName(
  rawName: string,
  hints: { bold?: boolean; italic?: boolean; serif?: boolean; mono?: boolean } = {},
): { family: BuiltinFontFamilyId; weight: FontWeight; italic: boolean; matchedByName: boolean } {
  const name = rawName.replace(/^[A-Z]{6}\+/, '');
  const lower = name.toLowerCase().replace(/[\s_]/g, '');
  let family: BuiltinFontFamilyId = hints.mono ? 'jetbrains-mono' : hints.serif ? 'source-serif' : 'inter';
  let matchedByName = false;
  for (const [re, fam] of NAME_RULES) {
    if (re.test(lower)) {
      family = fam;
      matchedByName = true;
      break;
    }
  }
  const bold = /bold|black|heavy|semibold|demibold|demi\b|extrabold/.test(lower) || !!hints.bold;
  const semibold = /semibold|demibold|demi\b/.test(lower);
  const medium = /medium/.test(lower);
  const italic = /italic|oblique|-it\b|(bold|regular|light|medium|semibold|black|book)it$/.test(lower) || !!hints.italic;
  const weight = nearestWeight(family, bold ? (semibold ? 600 : 700) : medium ? 500 : 400);
  return { family, weight, italic, matchedByName };
}
