/**
 * Reconnaissance typographique par les métriques : quand le nom de la police
 * d'un bloc ne suffit pas (sous-ensemble anonyme, police propriétaire), on
 * compare la largeur réelle de chaque ligne du PDF à celle qu'aurait chaque
 * famille candidate (mise en forme HarfBuzz), puis on corrige l'écart
 * résiduel par une approche, pour que le texte corrigé occupe la même place.
 */
import type { FontFamilyId, FontWeight } from '@/state/types';
import { shapeText, shapedWidth, type HbFont } from './typo/harfbuzz';

export interface LineSample {
  text: string;
  /** Largeur mesurée dans le PDF, en points. */
  width: number;
  /** Corps de la ligne (pt) ; à défaut, le corps commun passé au rapprochement. */
  size?: number;
}

export interface Candidate {
  family: FontFamilyId;
  weight: FontWeight;
  italic: boolean;
  hb: HbFont;
}

export interface MetricMatch {
  family: FontFamilyId;
  weight: FontWeight;
  italic: boolean;
  /** Écart relatif moyen de largeur (0 = identique). */
  error: number;
  /** Approche (pt) qui compense l'écart résiduel, 0 si inutile. */
  letterSpacing: number;
}

/** Largeur d'une ligne composée dans une police candidate (ligatures et crénage compris). */
export function candidateWidth(hb: HbFont, text: string, size: number): number {
  return (shapedWidth(shapeText(hb, text)) / hb.upem) * size;
}

/** Échantillons exploitables : lignes assez longues pour être discriminantes. */
export function usableSamples(lines: LineSample[]): LineSample[] {
  return lines.filter((l) => l.width > 0 && [...l.text.replace(/\s/g, '')].length >= 4);
}

/**
 * Choisit la famille dont les largeurs collent le mieux au PDF. `preferred`
 * (famille reconnue par son nom) l'emporte tant que son écart reste proche du
 * meilleur.
 */
export function matchByMetrics(samples: LineSample[], size: number, candidates: Candidate[], preferred?: FontFamilyId): MetricMatch | null {
  const lines = usableSamples(samples);
  if (!lines.length || !candidates.length || size <= 0) return null;
  const total = lines.reduce((n, l) => n + l.width, 0);
  const scored = candidates.map((c) => {
    let err = 0;
    let width = 0;
    for (const l of lines) {
      const w = candidateWidth(c.hb, l.text, l.size ?? size);
      width += w;
      err += Math.abs(w - l.width);
    }
    return { c, error: err / total, width };
  });
  scored.sort((a, b) => a.error - b.error);
  let best = scored[0];
  const pref = preferred ? scored.find((s) => s.c.family === preferred) : undefined;
  if (pref && pref.error <= best.error + 0.015) best = pref;

  // Écart systématique résiduel → approche (bornée), seulement s'il est net :
  // une approche désactive les ligatures, on ne l'applique pas pour 1 ou 2 %.
  const chars = lines.reduce((n, l) => n + [...l.text].length, 0);
  const ratio = total / best.width;
  let letterSpacing = 0;
  if (Math.abs(1 - ratio) > 0.03 && chars > 0) {
    letterSpacing = (total - best.width) / chars;
    letterSpacing = Math.max(-0.05 * size, Math.min(0.12 * size, letterSpacing));
    letterSpacing = Math.round(letterSpacing * 100) / 100;
  }
  return { family: best.c.family, weight: best.c.weight, italic: best.c.italic, error: best.error, letterSpacing };
}

/**
 * Famille livrée dont les avances de glyphes sont les plus proches de celles
 * d'une police incorporée (comparaison des caractères communs) : repli pour
 * les caractères absents de son sous-ensemble.
 */
export function closestByGlyphAdvances(target: HbFont, candidates: Candidate[]): Candidate | null {
  if (!candidates.length) return null;
  const unicodes = target.face.collectUnicodes();
  const sample: number[] = [];
  for (const cp of unicodes) if (cp > 32 && cp < 0x2000 && target.font.glyph(cp)) sample.push(cp);
  if (sample.length < 3) return null;
  let best: Candidate | null = null;
  let bestErr = Infinity;
  for (const c of candidates) {
    let err = 0;
    let n = 0;
    for (const cp of sample) {
      const g = c.hb.font.glyph(cp);
      if (!g) continue;
      const a = target.font.glyphHAdvance(target.font.glyph(cp)!) / target.upem;
      const b = c.hb.font.glyphHAdvance(g) / c.hb.upem;
      err += Math.abs(a - b);
      n++;
    }
    if (n < 3) continue;
    const mean = err / n + (sample.length - n) * 0.02;
    if (mean < bestErr) {
      bestErr = mean;
      best = c;
    }
  }
  return best;
}
