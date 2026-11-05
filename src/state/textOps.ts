/**
 * Opérations de haut niveau sur le texte : conversion d'un bloc du PDF en
 * bloc éditable (police devinée, couleurs échantillonnées, masque), hauteur
 * automatique et détection / correction des débordements.
 */
import { getPageCanvas } from '@/engine/canvasRegistry';
import { matchByMetrics, usableSamples, type Candidate } from '@/engine/fontMatch';
import { FONT_FAMILIES, ensureFontLoaded, ensureHbFont, getFamily, guessFontFromPdfName, hasItalic, nearestWeight } from '@/engine/fonts';
import { inflateRect } from '@/engine/geometry';
import { getFontInfo, type TextBlock } from '@/engine/text';
import { fitFontSize, layoutText, measureLine } from '@/engine/textLayout';
import { sampleRegionColors } from '@/lib/color';
import { createText } from './factories';
import { originalRevision } from './revisions';
import type { FontFamilyId, FontWeight, PageModel, Rect, TextElement, TextStyle } from './types';

export function autoHeight(text: string, style: TextStyle, width: number): number {
  return Math.max(style.fontSize * style.lineHeight, layoutText(text, style, width).height);
}

export interface TextOverflow {
  overflows: boolean;
  /** Dépassement vertical par rapport à la zone d'origine (points). */
  excess: number;
  /** Zone disponible (zone masquée d'origine ou boîte). */
  available: Rect;
  lineCount: number;
}

export function textOverflow(el: TextElement): TextOverflow {
  const layout = layoutText(el.text, el.style, el.rect.w);
  const available = el.mask?.enabled
    ? { x: el.rect.x, y: el.rect.y, w: el.rect.w, h: Math.max(0, el.mask.rect.y + el.mask.rect.h - el.rect.y) }
    : { ...el.rect };
  const bottom = el.rect.y + layout.height;
  const limit = available.y + available.h;
  const excess = Math.max(0, bottom - limit);
  const tooWide = layout.contentWidth > el.rect.w + 0.5;
  const tolerance = el.mask?.enabled ? el.style.fontSize * 0.35 : 0.5;
  return {
    overflows: (el.mask?.enabled ? excess > tolerance : false) || tooWide,
    excess,
    available,
    lineCount: layout.lines.length,
  };
}

/** Corps maximal tenant dans la zone d'origine. */
export function fitSizeForOverflow(el: TextElement): number {
  const { available } = textOverflow(el);
  return fitFontSize(el.text, el.style, { w: el.rect.w, h: Math.max(el.style.fontSize, available.h) });
}

/** Approche (négative) permettant de tenir sur une ligne / dans la largeur. */
export function fitLetterSpacing(el: TextElement): number {
  const layout = layoutText(el.text, { ...el.style, letterSpacing: 0 }, 1e6);
  const longest = layout.lines.reduce((a, l) => (l.width > a.width ? l : a), layout.lines[0]);
  if (!longest || longest.width <= el.rect.w) return el.style.letterSpacing;
  const chars = [...longest.text].length;
  return Math.max(-el.style.fontSize * 0.08, (el.rect.w - longest.width) / Math.max(1, chars) - 0.01);
}

/**
 * Convertit un bloc de texte détecté en élément éditable remplaçant l'original.
 */
export async function textElementFromBlock(page: PageModel, block: TextBlock, author: string): Promise<TextElement> {
  let fontGuess = guessFontFromPdfName('', {
    serif: block.genericFamily === 'serif',
    mono: block.genericFamily === 'monospace',
  });
  if (page.source) {
    const info = await getFontInfo(page.source.sourceId, page.source.index, block.fontName);
    if (info) fontGuess = guessFontFromPdfName(info.name, info);
  }
  const metric = await refineByMetrics(block, fontGuess);
  if (metric) fontGuess = { ...fontGuess, family: metric.family, weight: metric.weight, italic: metric.italic };
  await ensureFontLoaded(fontGuess.family, fontGuess.weight, fontGuess.italic).catch(() => undefined);

  let ink = '#111827';
  let background = '#FFFFFF';
  const entry = getPageCanvas(page.id);
  if (entry) {
    const s = entry.scale;
    const ctx = entry.canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      const sample = sampleRegionColors(ctx, block.rect.x * s, block.rect.y * s, block.rect.w * s, block.rect.h * s);
      if (sample) {
        ink = sample.ink.toUpperCase();
        background = sample.background.toUpperCase();
      }
    }
  }

  const style: TextStyle = {
    fontFamily: fontGuess.family,
    fontWeight: fontGuess.weight,
    italic: fontGuess.italic,
    fontSize: Math.round(block.size * 10) / 10,
    lineHeight: block.lines.length > 1 ? block.lineHeight : 1.2,
    letterSpacing: metric?.letterSpacing ?? 0,
    color: ink,
    align: block.align,
  };
  const firstBaseline = block.lines[0].baseline;
  const probe = layoutText('X', style, 100);
  const y = firstBaseline - probe.baselineOffset;
  // Largeur : celle du bloc, élargie si la police de substitution est plus large
  // (évite une césure parasite sur les blocs d'une ligne).
  let w = block.rect.w + block.size * 0.4;
  if (block.lines.length === 1) w = Math.max(w, measureLine(block.text, style) + 1);
  const x = block.align === 'center' ? block.rect.x + block.rect.w / 2 - w / 2 : block.align === 'right' ? block.rect.x + block.rect.w - w : block.rect.x;
  const maskRect = inflateRect(block.rect, 1, Math.max(0.6, block.size * 0.08));
  const h = autoHeight(block.text, style, w);
  const el = createText({ x, y, w, h }, author, block.text, style, {
    mask: { enabled: true, color: background, rect: maskRect },
    origin: { itemIndices: block.fragmentIndices, originalText: block.text, mixedStyles: block.mixedFonts },
  });
  el.erase = 'native';
  el.revisions = [originalRevision(block.text)];
  return el;
}

/**
 * Affine la police devinée par les largeurs réelles des lignes du bloc : la
 * famille reconnue par son nom est vérifiée, sinon toutes les familles de la
 * même catégorie (linéale, serif, chasse fixe) sont comparées.
 */
async function refineByMetrics(
  block: TextBlock,
  guess: { family: FontFamilyId; weight: FontWeight; italic: boolean; matchedByName: boolean },
) {
  const samples = block.lines.map((l) => ({ text: l.text, width: l.rect.w }));
  if (!usableSamples(samples).length) return null;
  const category = getFamily(guess.family).category;
  const families = guess.matchedByName ? [getFamily(guess.family)] : FONT_FAMILIES.filter((f) => f.category === category);
  const candidates = (
    await Promise.all(
      families.map(async (f): Promise<Candidate | null> => {
        const weight = nearestWeight(f.id, guess.weight);
        const italic = guess.italic && hasItalic(f.id, weight);
        try {
          return { family: f.id, weight, italic, hb: await ensureHbFont(f.id, weight, italic) };
        } catch {
          return null;
        }
      }),
    )
  ).filter((c): c is Candidate => !!c);
  return matchByMetrics(samples, block.size, candidates, guess.matchedByName ? guess.family : undefined);
}
