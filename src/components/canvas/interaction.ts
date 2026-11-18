/**
 * Géométrie d'interaction (tests de contact, poignées, accrochage au texte),
 * indépendante de React.
 */
import { denormalizeRect, normalizeRectIn, rectContainsPoint, unionRects } from '@/engine/geometry';
import type { TextBlock, TextLine } from '@/engine/text';
import type { PageElement, PageModel, Point, Rect } from '@/state/types';

export type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export function handlePoint(r: Rect, h: Handle): Point {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  switch (h) {
    case 'nw':
      return { x: r.x, y: r.y };
    case 'n':
      return { x: cx, y: r.y };
    case 'ne':
      return { x: r.x + r.w, y: r.y };
    case 'e':
      return { x: r.x + r.w, y: cy };
    case 'se':
      return { x: r.x + r.w, y: r.y + r.h };
    case 's':
      return { x: cx, y: r.y + r.h };
    case 'sw':
      return { x: r.x, y: r.y + r.h };
    case 'w':
      return { x: r.x, y: cy };
  }
}

export function handlesFor(el: PageElement): Handle[] {
  if (el.locked || el.type === 'note') return [];
  if (el.type === 'text') return ['w', 'e'];
  if (el.type === 'measure' && el.kind === 'distance') {
    // Une poignée par extrémité du segment : la faire glisser déplace ce point seul.
    return el.points.map(([nx, ny]) => {
      const v = ny < 0.25 ? 'n' : ny > 0.75 ? 's' : '';
      const h = nx < 0.25 ? 'w' : nx > 0.75 ? 'e' : '';
      return (v + h || 'e') as Handle;
    });
  }
  return HANDLES;
}

export function keepsAspect(el: PageElement): boolean {
  return el.type === 'image' || el.type === 'ink' || el.type === 'stamp';
}

export const HANDLE_CURSOR: Record<Handle, string> = {
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
};

/** Rectangle redimensionné depuis une poignée. */
export function resizeRect(orig: Rect, handle: Handle, dx: number, dy: number, keepAspect: boolean, min = 4): Rect {
  let { x, y, w, h } = orig;
  if (handle.includes('e')) w = orig.w + dx;
  if (handle.includes('w')) {
    w = orig.w - dx;
    x = orig.x + dx;
  }
  if (handle.includes('s')) h = orig.h + dy;
  if (handle.includes('n')) {
    h = orig.h - dy;
    y = orig.y + dy;
  }
  if (keepAspect && handle.length === 2 && orig.w > 0 && orig.h > 0) {
    const ratio = orig.w / orig.h;
    if (Math.abs(w / orig.w) > Math.abs(h / orig.h)) h = w / ratio;
    else w = h * ratio;
    if (handle.includes('w')) x = orig.x + orig.w - w;
    if (handle.includes('n')) y = orig.y + orig.h - h;
  }
  if (w < min) {
    if (handle.includes('w')) x -= min - w;
    w = min;
  }
  if (h < min) {
    if (handle.includes('n')) y -= min - h;
    h = min;
  }
  return { x, y, w, h };
}

export function hitElement(elements: PageElement[], p: Point, tolerance: number): PageElement | null {
  for (let i = elements.length - 1; i >= 0; i--) {
    const el = elements[i];
    const r = { x: el.rect.x - tolerance, y: el.rect.y - tolerance, w: el.rect.w + tolerance * 2, h: el.rect.h + tolerance * 2 };
    if (!rectContainsPoint(r, p)) continue;
    if (el.type === 'measure' && el.kind === 'distance') {
      // Segment : contact le long du trait seulement.
      const [a, b] = el.points.map(([nx, ny]) => ({ x: el.rect.x + nx * el.rect.w, y: el.rect.y + ny * el.rect.h }));
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const t = dx || dy ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy))) : 0;
      if (Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)) > tolerance + 3) continue;
    }
    if (el.type === 'markup') {
      const onPart = el.parts.some((part) => {
        const pr = denormalizeRect(part, el.rect);
        return rectContainsPoint({ x: pr.x - tolerance, y: pr.y - tolerance, w: pr.w + tolerance * 2, h: pr.h + tolerance * 2 }, p);
      });
      if (!onPart) continue;
    }
    return el;
  }
  return null;
}

export function hitHandle(el: PageElement, p: Point, tolerance: number): Handle | null {
  for (const h of handlesFor(el)) {
    const hp = handlePoint(el.rect, h);
    if (Math.abs(hp.x - p.x) <= tolerance && Math.abs(hp.y - p.y) <= tolerance) return h;
  }
  return null;
}

/** Indices des fragments déjà remplacés par un bloc éditable. */
export function replacedFragments(page: PageModel): Set<number> {
  const set = new Set<number>();
  for (const el of page.elements) if (el.type === 'text' && el.origin) el.origin.itemIndices.forEach((i) => set.add(i));
  return set;
}

export function hitBlock(blocks: TextBlock[], replaced: Set<number>, p: Point, tolerance = 1.5): TextBlock | null {
  for (const b of blocks) {
    if (!rectContainsPoint({ x: b.rect.x - tolerance, y: b.rect.y - tolerance, w: b.rect.w + tolerance * 2, h: b.rect.h + tolerance * 2 }, p)) continue;
    if (b.fragmentIndices.every((i) => replaced.has(i))) continue;
    return b;
  }
  return null;
}

/**
 * Parties d'un surlignage « comme une sélection de texte » entre deux points :
 * première ligne depuis le point de départ, lignes intermédiaires entières,
 * dernière ligne jusqu'au point d'arrivée. `null` s'il n'y a pas de texte.
 */
export function snapMarkupToLines(lines: TextLine[], a: Point, b: Point): Rect[] | null {
  const [start, end] = a.y <= b.y ? [a, b] : [b, a];
  const inside = (l: TextLine, y: number) => y >= l.rect.y - 1 && y <= l.rect.y + l.rect.h + 1;
  const sorted = [...lines].sort((p, q) => p.rect.y - q.rect.y);
  const xMin = Math.min(a.x, b.x);
  const xMax = Math.max(a.x, b.x);
  const candidates = sorted.filter(
    (l) => l.rect.y + l.rect.h >= start.y - 1 && l.rect.y <= end.y + 1 && l.rect.x <= xMax + 2 && l.rect.x + l.rect.w >= xMin - 2,
  );
  if (!candidates.length) return null;
  const sameLine = candidates.length === 1 || (inside(candidates[0], start.y) && inside(candidates[0], end.y));
  if (sameLine) {
    const l = candidates[0];
    const x0 = Math.max(l.rect.x, xMin);
    const x1 = Math.min(l.rect.x + l.rect.w, xMax);
    if (x1 - x0 < 1) return [{ ...l.rect }];
    return [{ x: x0, y: l.rect.y, w: x1 - x0, h: l.rect.h }];
  }
  return candidates.map((l, i) => {
    let x0 = l.rect.x;
    let x1 = l.rect.x + l.rect.w;
    if (i === 0) x0 = Math.min(Math.max(start.x, l.rect.x), x1 - 1);
    if (i === candidates.length - 1) x1 = Math.max(Math.min(end.x, x1), x0 + 1);
    return { x: x0, y: l.rect.y, w: x1 - x0, h: l.rect.h };
  });
}

export function partsToMarkupGeometry(parts: Rect[]): { rect: Rect; parts: Rect[] } {
  const rect = unionRects(parts)!;
  return { rect, parts: parts.map((p) => normalizeRectIn(p, rect)) };
}

/** Ligne de texte sous le point (clic simple avec un outil d'annotation). */
export function lineAt(lines: TextLine[], p: Point): TextLine | null {
  return lines.find((l) => rectContainsPoint({ x: l.rect.x - 1, y: l.rect.y - 1, w: l.rect.w + 2, h: l.rect.h + 2 }, p)) ?? null;
}
