import type { Margins, PageModel, Point, Rect, Rotation } from '@/state/types';

/** Matrice affine PDF [a b c d e f]. */
export type Matrix = [number, number, number, number, number, number];

export const ZERO_MARGINS: Margins = { top: 0, right: 0, bottom: 0, left: 0 };

export function normalizeRotation(deg: number): Rotation {
  const r = (((Math.round(deg / 90) * 90) % 360) + 360) % 360;
  return r as Rotation;
}

/* ------------------------------------------------------------------ */
/* Rectangles                                                          */
/* ------------------------------------------------------------------ */

export function rectFromPoints(a: Point, b: Point): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  };
}

export function unionRects(rects: Rect[]): Rect | null {
  if (!rects.length) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const r of rects) {
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w);
    y1 = Math.max(y1, r.y + r.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function intersectRects(a: Rect, b: Rect): Rect | null {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return intersectRects(a, b) !== null;
}

export function rectContainsPoint(r: Rect, p: Point): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

export function rectCenter(r: Rect): Point {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

export function inflateRect(r: Rect, dx: number, dy = dx): Rect {
  return { x: r.x - dx, y: r.y - dy, w: r.w + dx * 2, h: r.h + dy * 2 };
}

export function clampRectToBounds(r: Rect, width: number, height: number): Rect {
  const w = Math.min(r.w, width);
  const h = Math.min(r.h, height);
  return {
    x: Math.min(Math.max(r.x, 0), width - w),
    y: Math.min(Math.max(r.y, 0), height - h),
    w,
    h,
  };
}

/** Exprime `inner` en coordonnées normalisées (0–1) de `outer`. */
export function normalizeRectIn(inner: Rect, outer: Rect): Rect {
  const w = outer.w || 1;
  const h = outer.h || 1;
  return { x: (inner.x - outer.x) / w, y: (inner.y - outer.y) / h, w: inner.w / w, h: inner.h / h };
}

export function denormalizeRect(norm: Rect, outer: Rect): Rect {
  return { x: outer.x + norm.x * outer.w, y: outer.y + norm.y * outer.h, w: norm.w * outer.w, h: norm.h * outer.h };
}

export function roundRect(r: Rect, precision = 100): Rect {
  const q = (v: number) => Math.round(v * precision) / precision;
  return { x: q(r.x), y: q(r.y), w: q(r.w), h: q(r.h) };
}

/* ------------------------------------------------------------------ */
/* Espace de base ↔ espace final (recadrage + rotation utilisateur)     */
/* ------------------------------------------------------------------ */

type PageGeometry = Pick<PageModel, 'width' | 'height' | 'rotation' | 'crop'>;

export function croppedSize(page: PageGeometry): { w: number; h: number } {
  return {
    w: Math.max(1, page.width - page.crop.left - page.crop.right),
    h: Math.max(1, page.height - page.crop.top - page.crop.bottom),
  };
}

/** Taille affichée de la page, recadrage et rotation utilisateur appliqués. */
export function finalSize(page: PageGeometry): { w: number; h: number } {
  const { w, h } = croppedSize(page);
  return page.rotation % 180 === 0 ? { w, h } : { w: h, h: w };
}

export function baseToFinalPoint(p: Point, page: PageGeometry): Point {
  const { w: cw, h: ch } = croppedSize(page);
  const x = p.x - page.crop.left;
  const y = p.y - page.crop.top;
  switch (page.rotation) {
    case 90:
      return { x: ch - y, y: x };
    case 180:
      return { x: cw - x, y: ch - y };
    case 270:
      return { x: y, y: cw - x };
    default:
      return { x, y };
  }
}

export function finalToBasePoint(p: Point, page: PageGeometry): Point {
  const { w: cw, h: ch } = croppedSize(page);
  let x: number;
  let y: number;
  switch (page.rotation) {
    case 90:
      x = p.y;
      y = ch - p.x;
      break;
    case 180:
      x = cw - p.x;
      y = ch - p.y;
      break;
    case 270:
      x = cw - p.y;
      y = p.x;
      break;
    default:
      x = p.x;
      y = p.y;
  }
  return { x: x + page.crop.left, y: y + page.crop.top };
}

export function baseToFinalRect(r: Rect, page: PageGeometry): Rect {
  const a = baseToFinalPoint({ x: r.x, y: r.y }, page);
  const b = baseToFinalPoint({ x: r.x + r.w, y: r.y + r.h }, page);
  return rectFromPoints(a, b);
}

/**
 * Transformation CSS d'un conteneur de taille (cw × ch) × scale pour obtenir la
 * rotation utilisateur, avec `transform-origin: 0 0`.
 */
export function rotationCss(rotation: Rotation, cw: number, ch: number, scale: number): string {
  switch (rotation) {
    case 90:
      return `translate(${ch * scale}px, 0px) rotate(90deg)`;
    case 180:
      return `translate(${cw * scale}px, ${ch * scale}px) rotate(180deg)`;
    case 270:
      return `translate(0px, ${cw * scale}px) rotate(270deg)`;
    default:
      return 'none';
  }
}

/* ------------------------------------------------------------------ */
/* Espace affiché ↔ espace utilisateur PDF                              */
/* ------------------------------------------------------------------ */

/**
 * Matrice qui transforme des coordonnées « affichées, y vers le haut »
 * (origine en bas à gauche de la page telle qu'elle s'affiche avec `rotation`)
 * en coordonnées utilisateur PDF, pour une boîte `box` = [x0, y0, x1, y1].
 *
 * Utilisée comme CTM (opérateur `cm`) : tout ce qui est dessiné ensuite avec
 * pdf-lib en coordonnées affichées apparaît droit, quelle que soit /Rotate.
 */
export function displayToUserMatrix(rotation: Rotation, box: [number, number, number, number]): Matrix {
  const [x0, y0, x1, y1] = box;
  switch (rotation) {
    case 90:
      return [0, 1, -1, 0, x1, y0];
    case 180:
      return [-1, 0, 0, -1, x1, y1];
    case 270:
      return [0, -1, 1, 0, x0, y1];
    default:
      return [1, 0, 0, 1, x0, y0];
  }
}

export function applyMatrix(m: Matrix, p: Point): Point {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

export function displaySizeOf(rotation: Rotation, box: [number, number, number, number]): { w: number; h: number } {
  const w = box[2] - box[0];
  const h = box[3] - box[1];
  return rotation % 180 === 0 ? { w, h } : { w: h, h: w };
}

/** Point affiché (y vers le bas) → espace utilisateur PDF. */
export function displayDownToUser(
  p: Point,
  rotation: Rotation,
  box: [number, number, number, number],
): Point {
  const { h } = displaySizeOf(rotation, box);
  return applyMatrix(displayToUserMatrix(rotation, box), { x: p.x, y: h - p.y });
}

/**
 * Boîte de recadrage finale en espace utilisateur PDF, à partir des marges
 * exprimées dans l'espace de base de la page.
 */
export function cropBoxInUserSpace(
  page: Pick<PageModel, 'width' | 'height' | 'crop'>,
  baseRotation: Rotation,
  view: [number, number, number, number],
): [number, number, number, number] {
  const { crop } = page;
  const a = displayDownToUser({ x: crop.left, y: crop.top }, baseRotation, view);
  const b = displayDownToUser({ x: page.width - crop.right, y: page.height - crop.bottom }, baseRotation, view);
  return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)];
}

export function hasCrop(crop: Margins): boolean {
  return crop.top > 0.01 || crop.right > 0.01 || crop.bottom > 0.01 || crop.left > 0.01;
}
