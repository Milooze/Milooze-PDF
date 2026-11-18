import { uid } from '@/lib/id';
import { stripExtension } from '@/lib/format';
import { measureFrame } from '@/engine/measure';
import type { Branding, DocumentModel, ImageElement, InkElement, InkStroke, Margins, MarkupElement, MarkupKind, MeasureElement, NoteElement, PageModel, Point, Rect, ShapeElement, SourceDoc, StampElement, StampPreset, TextElement, TextStyle, LinkElement, LinkTarget } from './types';

export const A4: { width: number; height: number } = { width: 595.28, height: 841.89 };
export const LETTER: { width: number; height: number } = { width: 612, height: 792 };

export const noMargins = (): Margins => ({ top: 0, right: 0, bottom: 0, left: 0 });

export function defaultBranding(): Branding {
  return {
    header: { enabled: false, left: '{title}', center: '', right: '{date}' },
    footer: { enabled: false, left: '{author}', center: '', right: '' },
    pageNumbers: { enabled: false, format: 'Page {page} sur {total}', position: 'bottom-center' },
    watermark: {
      enabled: false,
      text: 'BROUILLON',
      opacity: 0.12,
      color: '#6366F1',
      fontSize: 72,
      angle: -35,
      tiled: false,
    },
    fontFamily: 'inter',
    fontSize: 8.5,
    color: '#64748B',
    margin: 28,
    skipFirstPage: false,
    dividers: true,
  };
}

export function defaultTextStyle(partial: Partial<TextStyle> = {}): TextStyle {
  return {
    fontFamily: 'inter',
    fontWeight: 400,
    italic: false,
    fontSize: 11,
    lineHeight: 1.3,
    letterSpacing: 0,
    color: '#111827',
    align: 'left',
    ...partial,
  };
}

export function pageFromSource(source: SourceDoc, index: number): PageModel {
  const info = source.pages[index];
  return {
    id: uid('pg_'),
    source: { sourceId: source.id, index },
    width: info.width,
    height: info.height,
    rotation: 0,
    crop: noMargins(),
    status: 'draft',
    label: null,
    elements: [],
  };
}

export function blankPage(width = A4.width, height = A4.height, label: string | null = null): PageModel {
  return {
    id: uid('pg_'),
    source: null,
    width,
    height,
    rotation: 0,
    crop: noMargins(),
    status: 'draft',
    label,
    elements: [],
  };
}

export function documentFromSource(source: SourceDoc): DocumentModel {
  return {
    title: source.info.title || stripExtension(source.name),
    pages: source.pages.map((_, i) => pageFromSource(source, i)),
    branding: defaultBranding(),
    metadata: { author: source.info.author ?? '', subject: '', keywords: '' },
  };
}

/* ------------------------------------------------------------------ */
/* Éléments                                                            */
/* ------------------------------------------------------------------ */

const base = (rect: Rect, author: string) => ({ id: uid('el_'), rect, createdAt: Date.now(), author });

export function createText(
  rect: Rect,
  author: string,
  text = '',
  style: Partial<TextStyle> = {},
  extra: Partial<Pick<TextElement, 'mask' | 'origin'>> = {},
): TextElement {
  return {
    ...base(rect, author),
    type: 'text',
    text,
    style: defaultTextStyle(style),
    mask: extra.mask ?? null,
    origin: extra.origin ?? null,
  };
}

export const MARKUP_DEFAULT_COLORS: Record<MarkupKind, string> = {
  highlight: '#FDE047',
  underline: '#10B981',
  strike: '#F43F5E',
};

export function createMarkup(kind: MarkupKind, rect: Rect, parts: Rect[], author: string, color?: string): MarkupElement {
  return {
    ...base(rect, author),
    type: 'markup',
    kind,
    parts,
    color: color ?? MARKUP_DEFAULT_COLORS[kind],
    opacity: kind === 'highlight' ? 0.4 : 0.9,
  };
}

export const NOTE_SIZE = 22;

export function createNote(x: number, y: number, author: string, text = '', color = '#F59E0B'): NoteElement {
  return {
    ...base({ x: x - NOTE_SIZE / 2, y: y - NOTE_SIZE / 2, w: NOTE_SIZE, h: NOTE_SIZE }, author),
    type: 'note',
    text,
    color,
    resolved: false,
  };
}

export const STAMP_PRESETS: Record<StampPreset, { label: string; color: string; name: string }> = {
  approved: { label: 'APPROUVÉ', color: '#10B981', name: 'Approuvé' },
  review: { label: 'À RÉVISER', color: '#F59E0B', name: 'À réviser' },
  ai: { label: 'MODIFIÉ PAR IA', color: '#8B5CF6', name: 'Modifié par IA' },
  confidential: { label: 'CONFIDENTIEL', color: '#F43F5E', name: 'Confidentiel' },
  custom: { label: 'VALIDÉ', color: '#6366F1', name: 'Personnalisé' },
};

export function createStamp(preset: StampPreset, center: { x: number; y: number }, author: string, label?: string): StampElement {
  const def = STAMP_PRESETS[preset];
  const text = (label ?? def.label).toUpperCase();
  const w = Math.max(110, 22 + text.length * 9.2);
  const h = 44;
  return {
    ...base({ x: center.x - w / 2, y: center.y - h / 2, w, h }, author),
    type: 'stamp',
    preset,
    label: text,
    color: def.color,
    showMeta: true,
    date: new Date().toISOString(),
  };
}

/**
 * Crée un tracé à main levée à partir de points absolus (espace de base).
 * La boîte englobante est élargie de l'épaisseur du trait.
 */
export function createInk(
  /** Points absolus (pt) ; `p` : pression du stylet (0–1), si disponible. */
  absoluteStrokes: { x: number; y: number; p?: number }[][],
  author: string,
  opts: { color: string; width: number; opacity?: number; signature?: boolean },
): InkElement | null {
  const pts = absoluteStrokes.flat();
  if (!pts.length) return null;
  // Le trait le plus épais d'un stylet atteint 1,4 × la largeur de base.
  const pad = opts.width * 0.7 + 1;
  let x0 = Math.min(...pts.map((p) => p.x)) - pad;
  let y0 = Math.min(...pts.map((p) => p.y)) - pad;
  let x1 = Math.max(...pts.map((p) => p.x)) + pad;
  let y1 = Math.max(...pts.map((p) => p.y)) + pad;
  if (x1 - x0 < 4) {
    x0 -= 2;
    x1 += 2;
  }
  if (y1 - y0 < 4) {
    y0 -= 2;
    y1 += 2;
  }
  const rect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  const strokes: InkStroke[] = absoluteStrokes
    .filter((s) => s.length > 0)
    .map((s) => ({
      points: s.map((p) => [round4((p.x - rect.x) / rect.w), round4((p.y - rect.y) / rect.h)] as [number, number]),
      ...(s.some((p) => p.p !== undefined) ? { pressures: s.map((p) => Math.round((p.p ?? 0.5) * 1000) / 1000) } : {}),
    }));
  return {
    ...base(rect, author),
    type: 'ink',
    strokes,
    color: opts.color,
    width: opts.width,
    opacity: opts.opacity ?? 1,
    signature: opts.signature ?? false,
  };
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

export function createImage(
  rect: Rect,
  author: string,
  img: { dataUrl: string; mime: 'image/png' | 'image/jpeg'; width: number; height: number },
): ImageElement {
  return {
    ...base(rect, author),
    type: 'image',
    dataUrl: img.dataUrl,
    mime: img.mime,
    naturalWidth: img.width,
    naturalHeight: img.height,
    opacity: 1,
  };
}

/** Mesure (distance ou surface) à partir de points de la page. */
export function createMeasure(kind: MeasureElement['kind'], pts: Point[], author: string, color = '#E11D48'): MeasureElement {
  const { rect, points } = measureFrame(pts);
  return { ...base(rect, author), type: 'measure', kind, points, color };
}

/** Zone cliquable vers une adresse web ou une page. */
export function createLink(rect: Rect, author: string, target: LinkTarget): LinkElement {
  return { ...base(rect, author), type: 'link', target };
}

export function createShape(rect: Rect, author: string, fill = '#FFFFFF', stroke: string | null = null): ShapeElement {
  return {
    ...base(rect, author),
    type: 'shape',
    fill,
    fillOpacity: 1,
    stroke,
    strokeWidth: 1,
  };
}

/** Copie profonde d'un élément avec un nouvel identifiant (duplication). */
export function cloneElement<T extends { id: string; rect: Rect; createdAt: number }>(el: T, dx = 12, dy = 12): T {
  const copy = structuredClone(el) as T;
  copy.id = uid('el_');
  copy.createdAt = Date.now();
  copy.rect = { ...copy.rect, x: copy.rect.x + dx, y: copy.rect.y + dy };
  return copy;
}
