/**
 * Opérations de haut niveau sur le texte : conversion d'un bloc du PDF en
 * bloc éditable fidèle (lignes, couleurs exactes, graisses, corps), hauteur
 * automatique et détection / correction des débordements.
 */
import { getPageCanvas } from '@/engine/canvasRegistry';
import { matchByMetrics, usableSamples, type Candidate } from '@/engine/fontMatch';
import { FONT_FAMILIES, ensureFontLoaded, ensureHbFont, getFamily, guessFontFromPdfName, hasItalic, nearestWeight } from '@/engine/fonts';
import { inflateRect } from '@/engine/geometry';
import { cloneRuns, remapRuns, runStyles } from '@/engine/richText';
import { extractPageText, getFontInfo, type PageText, type TextBlock, type TextFragment } from '@/engine/text';
import { canvasMeasurer, fitFontSize, layoutText } from '@/engine/textLayout';
import { assembleRichBlock, colorsForFragment, fitLineHeight, pageTextProbes, spacingCorrection, type ColorRange, type StyledFragment } from '@/engine/textStyles';
import { sampleRegionColors } from '@/lib/color';
import { useDocStore } from './documentStore';
import { createText } from './factories';
import { originalRevision } from './revisions';
import type { FontFamilyId, FontWeight, PageModel, Rect, TextElement, TextRun, TextStyle } from './types';

export function autoHeight(text: string, style: TextStyle, width: number, runs?: TextRun[] | null): number {
  return Math.max(style.fontSize * style.lineHeight, layoutText(text, style, width, canvasMeasurer, runs).height);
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
  const layout = layoutText(el.text, el.style, el.rect.w, canvasMeasurer, el.runs);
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
  return fitFontSize(el.text, el.style, { w: el.rect.w, h: Math.max(el.style.fontSize, available.h) }, canvasMeasurer, 4, el.runs);
}

/** Approche (négative) permettant de tenir sur une ligne / dans la largeur. */
export function fitLetterSpacing(el: TextElement): number {
  const layout = layoutText(el.text, { ...el.style, letterSpacing: 0 }, 1e6, canvasMeasurer, el.runs);
  const longest = layout.lines.reduce((a, l) => (l.width > a.width ? l : a), layout.lines[0]);
  if (!longest || longest.width <= el.rect.w) return el.style.letterSpacing;
  const chars = [...longest.text].length;
  return Math.max(-el.style.fontSize * 0.08, (el.rect.w - longest.width) / Math.max(1, chars) - 0.01);
}

/**
 * Convertit un bloc de texte détecté en élément éditable remplaçant l'original,
 * à l'identique : une ligne du PDF par ligne de texte, et pour chaque
 * caractère sa couleur exacte (lue dans le flux de contenu), sa graisse, son
 * italique, sa famille et son corps (segments de texte riche).
 */
export async function textElementFromBlock(page: PageModel, block: TextBlock, author: string, pageText?: PageText | null): Promise<TextElement> {
  const src = page.source;
  const text = pageText ?? (src ? await extractPageText(src.sourceId, src.index).catch(() => null) : null);
  const byIndex = new Map((text?.fragments ?? []).map((f) => [f.index, f]));
  const lineFrags = block.lines.map((l) => l.fragments.map((i) => byIndex.get(i)).filter((f): f is TextFragment => !!f).sort((a, b) => a.x - b.x));
  const allFrags = lineFrags.flat();

  // Couleur et police réelles de chaque caractère, lues dans le flux de contenu.
  const info = src ? useDocStore.getState().sources[src.sourceId]?.pages[src.index] : undefined;
  const probes = src && info ? await pageTextProbes(src.sourceId, src.index).catch(() => []) : [];
  const rangesOf = new Map<TextFragment, ColorRange[]>(allFrags.map((f) => [f, info ? colorsForFragment(f, probes, info) : []]));

  // Nom réel de chaque police (pdf.js ne le transmet plus) : BaseFont du flux.
  const pdfNames = new Map<string, Map<string, number>>();
  for (const [f, ranges] of rangesOf) {
    for (const r of ranges) {
      if (!r.font) continue;
      const m = pdfNames.get(f.fontName) ?? new Map<string, number>();
      m.set(r.font, (m.get(r.font) ?? 0) + r.end - r.start);
      pdfNames.set(f.fontName, m);
    }
  }
  const pdfNameOf = (fontName: string) => [...(pdfNames.get(fontName) ?? [])].sort((p, q) => q[1] - p[1])[0]?.[0] ?? '';

  // Polices : une devinette par police du PDF (nom, puis métriques pour la dominante).
  const guessFor = async (fontName: string, generic: string) => {
    const hints = { serif: generic === 'serif', mono: generic === 'monospace' };
    const font = src ? await getFontInfo(src.sourceId, src.index, fontName).catch(() => null) : null;
    return guessFontFromPdfName(
      font?.name || pdfNameOf(fontName),
      font ? { bold: font.bold, italic: font.italic, serif: font.serif || hints.serif, mono: font.mono || hints.mono } : hints,
    );
  };
  const guesses = new Map<string, Awaited<ReturnType<typeof guessFor>>>();
  for (const f of allFrags) if (!guesses.has(f.fontName)) guesses.set(f.fontName, await guessFor(f.fontName, f.genericFamily));
  const baseGuess = guesses.get(block.fontName) ?? (await guessFor(block.fontName, block.genericFamily));
  const dominant = allFrags.filter((f) => f.fontName === block.fontName);
  const metric = await refineByMetrics(dominant.length ? dominant : allFrags, baseGuess);
  const baseFamily = metric?.family ?? baseGuess.family;
  const familyFor = (fontName: string): FontFamilyId => {
    const g = guesses.get(fontName);
    // Autre famille reconnue par son nom (titre en serif dans un bloc linéal…).
    if (g && g.matchedByName && g.family !== baseGuess.family) return g.family;
    return baseFamily;
  };

  // Couleur inconnue dans le flux : relevé sur le rendu de la page.
  const entry = getPageCanvas(page.id);
  const ctx = entry?.canvas.getContext('2d', { willReadFrequently: true }) ?? null;
  const sampled = (r: Rect): string | null => {
    if (!entry || !ctx) return null;
    const k = entry.scale;
    const sample = sampleRegionColors(ctx, r.x * k, r.y * k, r.w * k, r.h * k);
    return sample ? sample.ink.toUpperCase() : null;
  };
  let background = '#FFFFFF';
  if (entry && ctx) {
    const k = entry.scale;
    const sample = sampleRegionColors(ctx, block.rect.x * k, block.rect.y * k, block.rect.w * k, block.rect.h * k);
    if (sample) background = sample.background.toUpperCase();
  }

  /** Style propre à un fragment (famille, graisse, italique, corps). */
  const fragStyle = (f: TextFragment): TextStyle => {
    const g = guesses.get(f.fontName) ?? baseGuess;
    const family = familyFor(f.fontName);
    const weight = nearestWeight(family, g.weight);
    const italic = g.italic && hasItalic(family, weight);
    return { fontFamily: family, fontWeight: weight, italic, fontSize: Math.round(f.size * 100) / 100, lineHeight: 1.2, letterSpacing: 0, color: '#000000', align: 'left' };
  };
  // Polices chargées avant de mesurer les fragments.
  const variants = new Map<string, TextStyle>();
  for (const f of allFrags) {
    const st = fragStyle(f);
    variants.set(`${st.fontFamily}|${st.fontWeight}|${st.italic}`, st);
  }
  await Promise.all([...variants.values()].map((st) => ensureFontLoaded(st.fontFamily, st.fontWeight, st.italic).catch(() => undefined)));

  const styled: StyledFragment[][] = lineFrags.map((frags) =>
    frags.map((f) => {
      const st = fragStyle(f);
      // Approche qui redonne au fragment sa largeur exacte dans le PDF (sans
      // ligatures dès qu'une approche s'applique, comme au rendu).
      const chars = [...f.str].length;
      let letterSpacing = spacingCorrection(f.w, canvasMeasurer.width(f.str, st), chars, f.size);
      if (letterSpacing) letterSpacing = spacingCorrection(f.w, canvasMeasurer.width(f.str, { ...st, letterSpacing }), chars, f.size) || letterSpacing;
      const base = { fontWeight: st.fontWeight, italic: st.italic, fontFamily: st.fontFamily, size: st.fontSize, letterSpacing };
      const ranges = rangesOf.get(f) ?? [];
      let fallback: string | null = null;
      const colorOf = (c: string | null) => c ?? (fallback ??= sampled({ x: f.x, y: f.top, w: f.w, h: f.h }) ?? '#111827');
      const styles = ranges.length
        ? ranges.map((r) => ({ start: r.start, end: r.end, style: { ...base, color: colorOf(r.color) } }))
        : [{ start: 0, end: f.str.length, style: { ...base, color: colorOf(null) } }];
      return { str: f.str, x: f.x, w: f.w, size: f.size, styles };
    }),
  );
  const rich = assembleRichBlock(styled);

  const style: TextStyle = {
    fontFamily: rich.base.fontFamily,
    fontWeight: rich.base.fontWeight,
    italic: rich.base.italic,
    fontSize: Math.round(rich.base.size * 100) / 100,
    lineHeight: 1.2,
    letterSpacing: rich.base.letterSpacing ?? 0,
    color: rich.base.color,
    align: block.align,
  };
  await Promise.all(runStyles(style, rich.runs).map((st) => ensureFontLoaded(st.fontFamily, st.fontWeight, st.italic).catch(() => undefined)));
  const unit = canvasMeasurer.metrics({ ...style, fontSize: 1 });
  style.lineHeight = fitLineHeight(
    block.lines.map((l) => l.baseline),
    rich.lineSizes,
    unit.ascent,
    unit.descent,
  );

  // Boîte : assez large pour chaque ligne (aucune césure ajoutée), alignée sur le bloc.
  const layout = layoutText(rich.text, style, 1e6, canvasMeasurer, rich.runs);
  const w = Math.max(block.rect.w, layout.contentWidth) * 1.015 + 1;
  const x = block.align === 'center' ? block.rect.x + block.rect.w / 2 - w / 2 : block.align === 'right' ? block.rect.x + block.rect.w - w : block.rect.x;
  const y = block.lines[0].baseline - (layout.lines[0]?.baseline ?? layoutText('X', style, 100).baselineOffset);
  const h = layoutText(rich.text, style, w, canvasMeasurer, rich.runs).height;
  const maskRect = inflateRect(block.rect, 1, Math.max(0.6, block.size * 0.08));
  const el = createText({ x, y, w, h }, author, rich.text, style, {
    mask: { enabled: true, color: background, rect: maskRect },
    origin: { itemIndices: block.fragmentIndices, originalText: rich.text, originalRuns: cloneRuns(rich.runs), mixedStyles: false },
  });
  if (rich.runs) el.runs = rich.runs;
  el.erase = 'native';
  el.revisions = [originalRevision(rich.text, Date.now(), rich.runs)];
  return el;
}

/** Remplace le texte d'un élément : segments de style reportés, hauteur recalculée. */
export function setElementText(d: Pick<TextElement, 'text' | 'runs' | 'style' | 'rect'>, text: string): void {
  if (d.runs?.length) {
    const runs = remapRuns(d.text, text, d.runs);
    if (runs) d.runs = runs;
    else delete d.runs;
  }
  d.text = text;
  d.rect.h = autoHeight(text, d.style, d.rect.w, d.runs);
}

/**
 * Affine la police devinée par les largeurs réelles des lignes du bloc : la
 * famille reconnue par son nom est vérifiée, sinon toutes les familles de la
 * même catégorie (linéale, serif, chasse fixe) sont comparées.
 */
async function refineByMetrics(
  frags: TextFragment[],
  guess: { family: FontFamilyId; weight: FontWeight; italic: boolean; matchedByName: boolean },
) {
  // Chaque échantillon garde son corps : un bloc mêle souvent plusieurs corps.
  const samples = frags.map((f) => ({ text: f.str, width: f.w, size: f.size }));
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
  const size = frags.length ? frags.reduce((n, f) => n + f.size, 0) / frags.length : 0;
  return matchByMetrics(samples, size, candidates, guess.matchedByName ? guess.family : undefined);
}
