/**
 * Opérations de haut niveau sur le texte : conversion d'un bloc du PDF en
 * bloc éditable fidèle (lignes, couleurs exactes, graisses, corps, polices
 * incorporées), hauteur automatique et détection / correction des débordements.
 */
import { getPageCanvas } from '@/engine/canvasRegistry';
import { coverRuns } from '@/engine/fontCoverage';
import { closestByGlyphAdvances, matchByMetrics, usableSamples, type Candidate } from '@/engine/fontMatch';
import { FONT_FAMILIES, ensureEmbeddedFamily, ensureFontLoaded, ensureHbFont, getFamily, guessFontFromPdfName, hasItalic, hbFontFor, nearestWeight, registerEmbeddedFamily } from '@/engine/fonts';
import { inflateRect } from '@/engine/geometry';
import { embeddedFamilyId } from '@/engine/pdfFonts';
import { cloneRuns, remapRuns, runStyles } from '@/engine/richText';
import { extractPageText, getFontInfo, type PageText, type TextBlock, type TextFragment } from '@/engine/text';
import { canvasMeasurer, fitFontSize, layoutText } from '@/engine/textLayout';
import { assembleRichBlock, colorsForFragment, fitLineHeight, pageTextProbes, spacingCorrection, type CharStyle, type ColorRange, type StyledFragment } from '@/engine/textStyles';
import { sampleRegionColors } from '@/lib/color';
import { useDocStore } from './documentStore';
import { createText } from './factories';
import { originalRevision } from './revisions';
import type { BuiltinFontFamilyId, FontFamilyId, FontWeight, PageModel, Rect, TextElement, TextRun, TextStyle } from './types';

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
  // Texte déplacé par l'écoulement : la zone réservée suit (et gagne la place libérée).
  const flowed = (el.flow?.dy ?? 0) + (el.flow?.grow ?? 0);
  const available = el.mask?.enabled
    ? { x: el.rect.x, y: el.rect.y, w: el.rect.w, h: Math.max(0, el.mask.rect.y + el.mask.rect.h + flowed - el.rect.y) }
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

/** Variante de police retenue pour une police du PDF. */
interface ResolvedFont {
  family: FontFamilyId;
  weight: FontWeight;
  italic: boolean;
  /** La police incorporée du PDF est réutilisée telle quelle. */
  embedded: boolean;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Convertit un bloc de texte détecté en élément éditable remplaçant l'original,
 * à l'identique : une ligne du PDF par ligne de texte, et pour chaque
 * caractère sa couleur exacte (lue dans le flux de contenu), sa graisse, son
 * italique, sa famille, son corps et son décalage (exposants) ; la police
 * incorporée du PDF est réutilisée quand c'est possible, sinon la famille
 * livrée la plus proche ; chaque fragment et chaque blanc gardent leur
 * largeur exacte (approche Tc, espacement Tw et écarts de chasse compensés).
 */
export async function textElementFromBlock(page: PageModel, block: TextBlock, author: string, pageText?: PageText | null): Promise<TextElement> {
  const src = page.source;
  const text = pageText ?? (src ? await extractPageText(src.sourceId, src.index).catch(() => null) : null);
  const byIndex = new Map((text?.fragments ?? []).map((f) => [f.index, f]));
  const lineFrags = block.lines.map((l) => l.fragments.map((i) => byIndex.get(i)).filter((f): f is TextFragment => !!f).sort((a, b) => a.x - b.x));
  const allFrags = lineFrags.flat();
  const ocr = block.fontName === 'ocr';

  // Couleur, police, approche et espacement réels de chaque caractère, lus dans le flux de contenu.
  const info = src ? useDocStore.getState().sources[src.sourceId]?.pages[src.index] : undefined;
  const probes = src && info && !ocr ? await pageTextProbes(src.sourceId, src.index).catch(() => []) : [];
  const rangesOf = new Map<TextFragment, ColorRange[]>(allFrags.map((f) => [f, info && probes.length ? colorsForFragment(f, probes, info) : []]));
  /** Plage dominante d'un fragment (approche, espacement). */
  const dominantRange = (f: TextFragment): ColorRange | undefined => {
    let best: ColorRange | undefined;
    for (const r of rangesOf.get(f) ?? []) if (!best || r.end - r.start > best.end - best.start) best = r;
    return best;
  };

  // Nom réel et référence de chaque police (pdf.js ne les transmet plus) : BaseFont et objet du flux.
  const pdfNames = new Map<string, Map<string, number>>();
  const pdfRefs = new Map<string, Map<string, number>>();
  for (const [f, ranges] of rangesOf) {
    for (const r of ranges) {
      const n = r.end - r.start;
      if (r.font) {
        const m = pdfNames.get(f.fontName) ?? new Map<string, number>();
        m.set(r.font, (m.get(r.font) ?? 0) + n);
        pdfNames.set(f.fontName, m);
      }
      if (r.fontRef) {
        const m = pdfRefs.get(f.fontName) ?? new Map<string, number>();
        m.set(r.fontRef, (m.get(r.fontRef) ?? 0) + n);
        pdfRefs.set(f.fontName, m);
      }
    }
  }
  const mostFrequent = (m: Map<string, number> | undefined) => [...(m ?? [])].sort((p, q) => q[1] - p[1])[0]?.[0] ?? '';

  // Polices : une devinette par police du PDF (nom), affinée par les métriques.
  const guessFor = async (fontName: string, generic: string) => {
    const hints = { serif: generic === 'serif', mono: generic === 'monospace' };
    const font = src && !ocr ? await getFontInfo(src.sourceId, src.index, fontName).catch(() => null) : null;
    return guessFontFromPdfName(
      font?.name || mostFrequent(pdfNames.get(fontName)),
      font ? { bold: font.bold, italic: font.italic, serif: font.serif || hints.serif, mono: font.mono || hints.mono } : hints,
    );
  };
  const guesses = new Map<string, Awaited<ReturnType<typeof guessFor>>>();
  for (const f of allFrags) if (!guesses.has(f.fontName)) guesses.set(f.fontName, await guessFor(f.fontName, f.genericFamily));
  const baseGuess = guesses.get(block.fontName) ?? (await guessFor(block.fontName, block.genericFamily));
  const dominant = allFrags.filter((f) => f.fontName === block.fontName);
  const baseMetric = await refineByMetrics(dominant.length ? dominant : allFrags, baseGuess, ocr);
  const baseFamily: BuiltinFontFamilyId = baseMetric?.family ?? baseGuess.family;

  const fonts = new Map<string, ResolvedFont>();
  for (const fontName of new Set(allFrags.map((f) => f.fontName))) {
    const g = guesses.get(fontName) ?? baseGuess;
    const frags = allFrags.filter((f) => f.fontName === fontName);
    // Famille livrée : reconnue par son nom, sinon par les largeurs de ses propres fragments.
    const metric = fontName === block.fontName ? baseMetric : await refineByMetrics(frags, g, ocr);
    const family: BuiltinFontFamilyId = metric?.family ?? (g.matchedByName ? g.family : baseFamily);
    const weight = nearestWeight(family, g.weight);
    const builtin: ResolvedFont = { family, weight, italic: g.italic && hasItalic(family, weight), embedded: false };
    // Police incorporée du PDF, réutilisée telle quelle quand elle est exploitable.
    const ref = mostFrequent(pdfRefs.get(fontName));
    const id = src && ref ? embeddedFamilyId(src.sourceId, ref, family) : null;
    if (id) {
      try {
        const fam = await ensureEmbeddedFamily(id);
        if (fam) {
          const variant = fam.variants[0];
          await ensureFontLoaded(id, variant.weight, variant.italic);
          // Famille de repli (caractères absents du sous-ensemble) : celle dont les
          // avances de glyphes sont les plus proches de la police incorporée.
          const finalId = await embeddedWithFallback(id, fam, src!.sourceId, ref);
          fonts.set(fontName, { family: finalId, weight: variant.weight, italic: variant.italic, embedded: true });
          continue;
        }
      } catch {
        /* police refusée : famille livrée */
      }
    }
    fonts.set(fontName, builtin);
  }
  const fontOf = (f: TextFragment): ResolvedFont => fonts.get(f.fontName) ?? { family: baseFamily, weight: nearestWeight(baseFamily, baseGuess.weight), italic: false, embedded: false };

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

  /** Style propre à un fragment (famille, graisse, italique, corps), sans approche. */
  const fragStyle = (f: TextFragment): TextStyle => {
    const font = fontOf(f);
    return { fontFamily: font.family, fontWeight: font.weight, italic: font.italic, fontSize: Math.round(f.size * 100) / 100, lineHeight: 1.2, letterSpacing: 0, color: '#000000', align: 'left' };
  };
  // Polices chargées avant de mesurer les fragments.
  const variants = new Map<string, TextStyle>();
  for (const f of allFrags) {
    const st = fragStyle(f);
    variants.set(`${st.fontFamily}|${st.fontWeight}|${st.italic}`, st);
  }
  await Promise.all([...variants.values()].map((st) => ensureFontLoaded(st.fontFamily, st.fontWeight, st.italic).catch(() => undefined)));

  const styled: StyledFragment[][] = lineFrags.map((frags, li) => {
    const lineBaseline = block.lines[li].baseline;
    let prev: TextFragment | null = null;
    return frags.map((f) => {
      const st = fragStyle(f);
      const range = dominantRange(f);
      const tc = range?.tc ?? 0;
      const tw = range?.tw ?? 0;
      const codepoints = [...f.str];
      const chars = codepoints.length;
      const spaces = codepoints.filter((c) => c === ' ').length;
      // Largeur composée avec une approche donnée (sans ligatures dès qu'une approche s'applique, comme au rendu).
      const widthWith = (ls: number) => canvasMeasurer.width(f.str, { ...st, letterSpacing: ls }) + ls * chars + tw * spaces;
      // Approche : Tc du flux, puis correction qui redonne au fragment sa largeur exacte
      // (écarts de chasse entre la police d'origine et sa remplaçante).
      let letterSpacing = tc;
      let delta = spacingCorrection(f.w, widthWith(letterSpacing), chars, f.size);
      if (delta) {
        letterSpacing += delta;
        delta = spacingCorrection(f.w, widthWith(letterSpacing), chars, f.size);
        if (delta) letterSpacing += delta;
      }
      letterSpacing = round3(letterSpacing);
      // Décalage de ligne de base (exposant, indice) par rapport à la ligne.
      const rise = Math.abs(lineBaseline - f.baseline) > 0.02 ? round3(lineBaseline - f.baseline) : 0;
      const base: Omit<CharStyle, 'color'> = { fontWeight: st.fontWeight, italic: st.italic, fontFamily: st.fontFamily, size: st.fontSize, letterSpacing, ...(rise ? { rise } : {}) };
      const ranges = rangesOf.get(f) ?? [];
      let fallback: string | null = null;
      const colorOf = (c: string | null) => c ?? (fallback ??= sampled({ x: f.x, y: f.top, w: f.w, h: f.h }) ?? '#111827');
      const colored = ranges.length
        ? ranges.map((r) => ({ start: r.start, end: r.end, style: { ...base, color: colorOf(r.color) } as CharStyle }))
        : [{ start: 0, end: f.str.length, style: { ...base, color: colorOf(null) } as CharStyle }];
      // Espacement des mots (Tw) : porté par les seules espaces du fragment.
      const styles: StyledFragment['styles'] = [];
      for (const r of colored) {
        for (let i = r.start; i < r.end; i++) {
          const isSpace = f.str[i] === ' ' && tw !== 0;
          const style = isSpace ? { ...r.style, letterSpacing: round3(letterSpacing + tw) } : r.style;
          const last = styles[styles.length - 1];
          if (last && last.end === i && last.style === style) last.end = i + 1;
          else if (last && last.end === i && !isSpace && last.style.letterSpacing === style.letterSpacing && last.style.color === style.color) last.end = i + 1;
          else styles.push({ start: i, end: i + 1, style });
        }
      }
      const out: StyledFragment = { str: f.str, x: f.x, w: f.w, size: f.size, styles };
      // Blanc entre deux fragments : l'espace insérée garde la largeur réelle du blanc.
      if (prev) {
        const gap = f.x - (prev.x + prev.w);
        if (gap > Math.min(prev.size, f.size) * 0.18 && !/\s$/.test(prev.str) && !/^\s/.test(f.str)) {
          const prevStyle = fragStyle(prev);
          const spaceBefore = round3(gap - canvasMeasurer.width(' ', prevStyle));
          out.spaceBefore = spaceBefore;
        }
      }
      prev = f;
      return out;
    });
  });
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
  const runs = coverRuns(rich.text, style, rich.runs);
  await Promise.all(runStyles(style, runs).map((st) => ensureFontLoaded(st.fontFamily, st.fontWeight, st.italic).catch(() => undefined)));
  const unit = canvasMeasurer.metrics({ ...style, fontSize: 1 });
  style.lineHeight = fitLineHeight(
    block.lines.map((l) => l.baseline),
    rich.lineSizes,
    unit.ascent,
    unit.descent,
  );

  // Boîte : assez large pour chaque ligne (aucune césure ajoutée), alignée sur le bloc.
  const layout = layoutText(rich.text, style, 1e6, canvasMeasurer, runs);
  let w = Math.max(block.rect.w, layout.contentWidth) * 1.015 + 1;
  let x = block.align === 'center' ? block.rect.x + block.rect.w / 2 - w / 2 : block.align === 'right' ? block.rect.x + block.rect.w - w : block.rect.x;
  // Cellule de tableau : toute la largeur libre de la colonne, ancrée comme la colonne.
  if (block.cell) {
    const { cell } = block;
    const right = block.rect.x + block.rect.w;
    if (block.align === 'right') {
      // Le bord droit du texte ne bouge pas : la cellule s'étend vers la gauche.
      x = Math.min(right - w, cell.x);
      w = right - x;
    } else if (block.align === 'center') {
      const c = block.rect.x + block.rect.w / 2;
      const half = Math.max(w / 2, Math.min(c - cell.x, cell.x + cell.w - c));
      x = c - half;
      w = half * 2;
    } else w = Math.max(w, cell.x + cell.w - x);
  }
  const y = block.lines[0].baseline - (layout.lines[0]?.baseline ?? layoutText('X', style, 100).baselineOffset);
  const h = layoutText(rich.text, style, w, canvasMeasurer, runs).height;
  const maskRect = inflateRect(block.rect, 1, Math.max(0.6, block.size * 0.08));
  const el = createText({ x, y, w, h }, author, rich.text, style, {
    mask: { enabled: true, color: background, rect: maskRect },
    origin: { itemIndices: block.fragmentIndices, originalText: rich.text, originalRuns: cloneRuns(runs), mixedStyles: false },
  });
  if (runs) el.runs = runs;
  if (block.cell) el.cellFit = { letterSpacing: style.letterSpacing, fontSize: style.fontSize };
  // Page scannée (blocs OCR) : rien à effacer dans le flux, un aplat recouvre l'image.
  el.erase = ocr ? 'cover' : 'native';
  el.revisions = [originalRevision(rich.text, Date.now(), runs)];
  return el;
}

/**
 * Remplace le texte d'un élément : segments de style reportés (les caractères
 * absents d'une police incorporée passent dans sa famille de repli), hauteur
 * recalculée.
 */
export function setElementText(d: Pick<TextElement, 'text' | 'runs' | 'style' | 'rect' | 'cellFit'>, text: string): void {
  setElementRich(d, text, d.runs?.length ? remapRuns(d.text, text, d.runs) : undefined);
}

/** Remplace texte et segments d'un élément (collage, coupure) : couverture des polices et hauteur recalculées. */
export function setElementRich(d: Pick<TextElement, 'text' | 'runs' | 'style' | 'rect' | 'cellFit'>, text: string, runs: TextRun[] | undefined | null): void {
  const covered = coverRuns(text, d.style, runs);
  if (covered) d.runs = covered;
  else delete d.runs;
  d.text = text;
  fitCell(d);
  d.rect.h = autoHeight(text, d.style, d.rect.w, d.runs);
}

/** Approche de base modifiée de `delta` : les approches propres aux segments suivent. */
function shiftLetterSpacing(d: Pick<TextElement, 'runs' | 'style'>, next: number): void {
  const delta = next - d.style.letterSpacing;
  if (!delta) return;
  if (d.runs) for (const r of d.runs) if (r.letterSpacing !== undefined) r.letterSpacing = round3(r.letterSpacing + delta);
  d.style.letterSpacing = round3(next);
}

/**
 * Cellule de tableau : le texte tient dans la largeur de la colonne, sur ses
 * lignes (pas de retour automatique). Repart toujours des valeurs d'origine :
 * approche resserrée jusqu'à 8 % du corps, puis corps réduit jusqu'à 70 %.
 */
export function fitCell(d: Pick<TextElement, 'text' | 'runs' | 'style' | 'rect' | 'cellFit'>): void {
  const orig = d.cellFit;
  if (!orig) return;
  shiftLetterSpacing(d, orig.letterSpacing);
  d.style.fontSize = orig.fontSize;
  const lines = d.text.split('\n').length;
  const fits = () => {
    const l = layoutText(d.text, d.style, d.rect.w, canvasMeasurer, d.runs);
    return l.lines.length <= lines && l.contentWidth <= d.rect.w + 0.5;
  };
  if (fits()) return;
  // Largeur naturelle de la ligne la plus longue, sans retour.
  const natural = layoutText(d.text, d.style, 1e6, canvasMeasurer, d.runs);
  const longest = natural.lines.reduce((a, l) => (l.width > a.width ? l : a), natural.lines[0]);
  const chars = Math.max(1, [...(longest?.text ?? '')].length);
  const need = (d.rect.w - (longest?.width ?? 0)) / chars - 0.01;
  shiftLetterSpacing(d, Math.max(orig.letterSpacing - orig.fontSize * 0.08, orig.letterSpacing + need));
  if (fits()) return;
  const size = fitFontSize(d.text, d.style, { w: d.rect.w, h: lines * d.style.fontSize * d.style.lineHeight + 0.5 }, canvasMeasurer, orig.fontSize * 0.7, d.runs);
  d.style.fontSize = Math.round(size * 100) / 100;
}

/**
 * Affine la police devinée par les largeurs réelles des fragments : la
 * famille reconnue par son nom est vérifiée, sinon toutes les familles
 * livrées sont comparées (toutes catégories : un nom de sous-ensemble anonyme
 * ne dit pas si la police est linéale ou serif).
 */
async function refineByMetrics(
  frags: TextFragment[],
  guess: { family: BuiltinFontFamilyId; weight: FontWeight; italic: boolean; matchedByName: boolean },
  allCategories = false,
) {
  // Chaque échantillon garde son corps : un bloc mêle souvent plusieurs corps.
  const samples = frags.map((f) => ({ text: f.str, width: f.w, size: f.size }));
  if (!usableSamples(samples).length) return null;
  const category = getFamily(guess.family).category;
  const families = guess.matchedByName ? [getFamily(guess.family)] : allCategories ? FONT_FAMILIES : FONT_FAMILIES.filter((f) => f.category === category || f.category !== 'mono');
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
  const match = matchByMetrics(samples, size, candidates, guess.matchedByName ? guess.family : undefined);
  return match ? { ...match, family: match.family as BuiltinFontFamilyId } : null;
}

/**
 * Ré-enregistre une police incorporée sous l'identifiant qui porte sa vraie
 * famille de repli : comparaison des avances de glyphes avec chaque famille
 * livrée (toutes catégories), bien plus sûre que les largeurs de quelques mots.
 */
async function embeddedWithFallback(id: FontFamilyId, fam: ReturnType<typeof getFamily>, sourceId: string, ref: string): Promise<FontFamilyId> {
  const variant = fam.variants[0];
  const hb = hbFontFor({ fontFamily: id, fontWeight: variant.weight, italic: variant.italic });
  if (!hb || !fam.embedded) return id;
  const candidates = (
    await Promise.all(
      FONT_FAMILIES.map(async (f): Promise<Candidate | null> => {
        const weight = nearestWeight(f.id, variant.weight);
        const italic = variant.italic && hasItalic(f.id, weight);
        try {
          return { family: f.id, weight, italic, hb: await ensureHbFont(f.id, weight, italic) };
        } catch {
          return null;
        }
      }),
    )
  ).filter((c): c is Candidate => !!c);
  const best = closestByGlyphAdvances(hb, candidates);
  if (!best || best.family === fam.embedded.fallback) return id;
  const finalId = embeddedFamilyId(sourceId, ref, best.family as BuiltinFontFamilyId);
  if (!finalId) return id;
  registerEmbeddedFamily(finalId, {
    label: fam.label,
    bytes: fam.embedded.bytes,
    weight: variant.weight,
    italic: variant.italic,
    mono: getFamily(best.family).category === 'mono',
    cff: fam.embedded.cff,
    mapped: fam.embedded.mapped,
  });
  await ensureFontLoaded(finalId, variant.weight, variant.italic);
  return finalId;
}
