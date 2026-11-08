/**
 * Texte « vu » d'une page : fragments d'origine non masqués + blocs édités,
 * dans l'ordre logique du flux. Sert au diff original ↔ version raffinée et à
 * l'extraction structurée (Markdown / JSON).
 */
import { rectCenter, rectContainsPoint } from '@/engine/geometry';
import type { PageText, TextFragment } from '@/engine/text';
import { canvasMeasurer, layoutText, measureLine, type Measurer } from '@/engine/textLayout';
import type { PageModel, Rect, TextElement } from '@/state/types';

export interface Token {
  text: string;
  rect: Rect;
  origin: 'original' | 'edited' | 'added';
  elementId?: string;
}

/** Découpe un fragment en mots, positions estimées au prorata des caractères. */
export function fragmentWords(f: TextFragment): Token[] {
  const out: Token[] = [];
  const len = [...f.str].length || 1;
  const re = /\S+/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(f.str))) {
    const start = [...f.str.slice(0, m.index)].length;
    const n = [...m[0]].length;
    out.push({
      text: m[0],
      rect: { x: f.x + (f.w * start) / len, y: f.top, w: Math.max(1, (f.w * n) / len), h: f.h },
      origin: 'original',
    });
  }
  return out;
}

export function originalTokens(text: PageText | null): Token[] {
  if (!text) return [];
  return [...text.fragments].sort((a, b) => a.index - b.index).flatMap(fragmentWords);
}

/** Zones opaques qui cachent le contenu d'origine (masques de texte, aplats opaques), avec leur couleur. */
export function maskPaints(page: PageModel): { rect: Rect; color: string }[] {
  const out: { rect: Rect; color: string }[] = [];
  for (const el of page.elements) {
    if (el.type === 'text' && el.mask?.enabled) out.push({ rect: el.mask.rect, color: el.mask.color });
    if (el.type === 'shape' && el.fillOpacity >= 0.9) out.push({ rect: el.rect, color: el.fill });
  }
  return out;
}

/**
 * Zones qui recouvrent le contenu d'origine SANS l'effacer du fichier : aplats
 * opaques et masques en mode `cover` (les blocs en effacement natif en sont
 * exclus, leurs glyphes étant retirés du flux).
 */
export function coverPaints(page: PageModel): { rect: Rect; color: string }[] {
  const out: { rect: Rect; color: string }[] = [];
  for (const el of page.elements) {
    if (el.type === 'text' && el.mask?.enabled && (!el.origin || el.erase === 'cover')) out.push({ rect: el.mask.rect, color: el.mask.color });
    if (el.type === 'shape' && el.fillOpacity >= 0.9) out.push({ rect: el.rect, color: el.fill });
  }
  return out;
}

export function hidingRects(page: PageModel): Rect[] {
  return maskPaints(page).map((m) => m.rect);
}

export function isHidden(rect: Rect, hiders: Rect[]): boolean {
  const c = rectCenter(rect);
  return hiders.some((h) => rectContainsPoint(h, c));
}

export function elementLineFragments(el: TextElement, indexBase: number, measurer: Measurer = canvasMeasurer): TextFragment[] {
  const layout = layoutText(el.text, el.style, el.rect.w, measurer, el.runs);
  const glyphH = layout.ascent + layout.descent;
  return layout.lines
    .filter((l) => l.text.trim())
    .map((l, i) => ({
      index: indexBase + i,
      str: l.text,
      x: el.rect.x + l.x,
      top: el.rect.y + l.baseline - layout.ascent,
      w: l.width,
      h: glyphH,
      baseline: el.rect.y + l.baseline,
      size: el.style.fontSize,
      fontName: `el:${el.style.fontFamily}:${el.style.fontWeight}${el.style.italic ? 'i' : ''}`,
      genericFamily: el.style.fontFamily === 'source-serif' ? 'serif' : el.style.fontFamily === 'jetbrains-mono' ? 'monospace' : 'sans-serif',
    }));
}

export function elementWords(el: TextElement, origin: Token['origin'], measurer: Measurer = canvasMeasurer): Token[] {
  const layout = layoutText(el.text, el.style, el.rect.w, measurer, el.runs);
  const out: Token[] = [];
  const glyphH = layout.ascent + layout.descent;
  for (const line of layout.lines) {
    const re = /\S+/gu;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line.text))) {
      const before = measureLine(line.text.slice(0, m.index), el.style, measurer);
      const w = measureLine(m[0], el.style, measurer);
      out.push({
        text: m[0],
        rect: { x: el.rect.x + line.x + before, y: el.rect.y + line.baseline - layout.ascent, w, h: glyphH },
        origin,
        elementId: el.id,
      });
    }
  }
  return out;
}

/**
 * Jetons de la page telle qu'elle sera exportée. Les blocs édités prennent la
 * place logique des fragments qu'ils remplacent ; les ajouts sont placés en fin
 * de flux, dans l'ordre de lecture.
 */
export function currentTokens(page: PageModel, text: PageText | null, measurer: Measurer = canvasMeasurer): Token[] {
  const hiders = hidingRects(page);
  const texts = page.elements.filter((e): e is TextElement => e.type === 'text' && e.text.trim().length > 0);
  const anchored = new Map<number, TextElement[]>();
  const added: TextElement[] = [];
  for (const el of texts) {
    if (el.origin?.itemIndices.length) {
      const key = Math.min(...el.origin.itemIndices);
      anchored.set(key, [...(anchored.get(key) ?? []), el]);
    } else {
      added.push(el);
    }
  }
  const out: Token[] = [];
  const frags = text ? [...text.fragments].sort((a, b) => a.index - b.index) : [];
  const placed = new Set<string>();
  for (const f of frags) {
    for (const el of anchored.get(f.index) ?? []) {
      out.push(...elementWords(el, 'edited', measurer));
      placed.add(el.id);
    }
    out.push(...fragmentWords(f).filter((t) => !isHidden(t.rect, hiders)));
  }
  for (const [, els] of anchored) for (const el of els) if (!placed.has(el.id)) out.push(...elementWords(el, 'edited', measurer));
  added.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  for (const el of added) out.push(...elementWords(el, 'added', measurer));
  return out;
}

/** Fragments visibles de la page (originaux non masqués + lignes des blocs), pour la structuration. */
export function visibleFragments(page: PageModel, text: PageText | null, measurer: Measurer = canvasMeasurer): TextFragment[] {
  const hiders = hidingRects(page);
  const out: TextFragment[] = [];
  for (const f of text?.fragments ?? []) {
    const words = fragmentWords(f);
    const visible = words.filter((t) => !isHidden(t.rect, hiders));
    if (visible.length === words.length) out.push(f);
    else if (visible.length) {
      // Fragment partiellement masqué : on ne garde que les mots visibles.
      const first = visible[0].rect;
      const last = visible[visible.length - 1].rect;
      out.push({ ...f, str: visible.map((t) => t.text).join(' '), x: first.x, w: last.x + last.w - first.x });
    }
  }
  let base = 1_000_000;
  for (const el of page.elements) {
    if (el.type !== 'text' || !el.text.trim()) continue;
    const lines = elementLineFragments(el, base, measurer);
    base += lines.length + 1;
    out.push(...lines);
  }
  return out;
}
