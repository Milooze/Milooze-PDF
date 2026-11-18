/**
 * Mesures sur plan : distances et surfaces, converties à l'échelle de la page
 * (échelle du plan « 1:50 », ou étalonnage sur une cote connue).
 */
import type { MeasureElement, MeasureUnit, PageScale, Point, Rect } from '@/state/types';

/** Corps et épaisseur des mesures (pt) : lisibles sur un plan A3 sans masquer le dessin. */
export const MEASURE_TEXT = 7;
export const MEASURE_LINE = 0.9;

/** Millimètres par point PDF (1 pt = 1/72 de pouce). */
export const MM_PER_PT = 25.4 / 72;

export const UNIT_MM: Record<MeasureUnit, number> = { mm: 1, cm: 10, m: 1000 };

export const DEFAULT_SCALE: PageScale = { mmPerPt: MM_PER_PT, unit: 'mm', label: '1:1' };

/** Échelles usuelles des plans. */
export const COMMON_RATIOS = [1, 2, 5, 10, 20, 25, 50, 75, 100, 200, 250, 500, 1000, 2000, 5000];

export function scaleFromRatio(ratio: number, unit: MeasureUnit): PageScale {
  return { mmPerPt: ratio * MM_PER_PT, unit, label: `1:${ratio}` };
}

/** Échelle telle qu'une longueur mesurée (pt) vaille `real` dans l'unité donnée. */
export function scaleFromCalibration(lengthPt: number, real: number, unit: MeasureUnit): PageScale | null {
  if (!(lengthPt > 0) || !(real > 0)) return null;
  const mmPerPt = (real * UNIT_MM[unit]) / lengthPt;
  // Rapport équivalent lisible (« ≈ 1:48,6 ») pour l'interface.
  const ratio = mmPerPt / MM_PER_PT;
  const nice = ratio >= 10 ? Math.round(ratio) : Math.round(ratio * 10) / 10;
  return { mmPerPt, unit, label: `Étalonnée (≈ 1:${nf(nice, 1)})` };
}

const nf = (v: number, digits: number) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: digits, minimumFractionDigits: 0 }).format(v);

/** Points d'une mesure dans l'espace de la page. */
export function measurePoints(el: Pick<MeasureElement, 'points' | 'rect'>): Point[] {
  return el.points.map(([nx, ny]) => ({ x: el.rect.x + nx * el.rect.w, y: el.rect.y + ny * el.rect.h }));
}

export function polylineLength(pts: Point[]): number {
  let n = 0;
  for (let i = 1; i < pts.length; i++) n += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return n;
}

/** Aire d'un polygone (formule du lacet), en pt². */
export function polygonArea(pts: Point[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a) / 2;
}

/** Longueur réelle lisible : « 7 718 mm », « 771,8 cm », « 7,72 m ». */
export function formatLength(pt: number, scale: PageScale = DEFAULT_SCALE): string {
  const mm = pt * scale.mmPerPt;
  const v = mm / UNIT_MM[scale.unit];
  const digits = scale.unit === 'mm' ? (v < 10 ? 1 : 0) : scale.unit === 'cm' ? 1 : 2;
  return `${nf(v, digits)} ${scale.unit}`;
}

/** Surface réelle lisible, en unité carrée adaptée (mm², cm² ou m²). */
export function formatArea(pt2: number, scale: PageScale = DEFAULT_SCALE): string {
  const mm2 = pt2 * scale.mmPerPt * scale.mmPerPt;
  if (scale.unit === 'm' || mm2 >= 1e6) return `${nf(mm2 / 1e6, 2)} m²`;
  if (scale.unit === 'cm' || mm2 >= 1e4) return `${nf(mm2 / 100, 1)} cm²`;
  return `${nf(mm2, 0)} mm²`;
}

export function measureValue(el: Pick<MeasureElement, 'kind' | 'points' | 'rect'>): number {
  const pts = measurePoints(el);
  return el.kind === 'distance' ? polylineLength(pts) : polygonArea(pts);
}

export function measureLabel(el: Pick<MeasureElement, 'kind' | 'points' | 'rect'>, scale: PageScale = DEFAULT_SCALE): string {
  return el.kind === 'distance' ? formatLength(measureValue(el), scale) : formatArea(measureValue(el), scale);
}

/** Cadre et points normalisés d'une mesure à partir de points de la page. */
export function measureFrame(pts: Point[]): { rect: Rect; points: [number, number][] } {
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  let x0 = Math.min(...xs);
  let y0 = Math.min(...ys);
  let x1 = Math.max(...xs);
  let y1 = Math.max(...ys);
  // Cadre jamais nul (segment horizontal ou vertical) : les points restent normalisables.
  if (x1 - x0 < 1) {
    const c = (x0 + x1) / 2;
    x0 = c - 0.5;
    x1 = c + 0.5;
  }
  if (y1 - y0 < 1) {
    const c = (y0 + y1) / 2;
    y0 = c - 0.5;
    y1 = c + 0.5;
  }
  const rect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  return { rect, points: pts.map((p) => [(p.x - x0) / rect.w, (p.y - y0) / rect.h] as [number, number]) };
}

/** Point d'arrivée contraint à un multiple de 45° (touche Maj). */
export function snapAngle(a: Point, b: Point): Point {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  const step = Math.PI / 4;
  const ang = Math.round(Math.atan2(dy, dx) / step) * step;
  return { x: a.x + Math.cos(ang) * len, y: a.y + Math.sin(ang) * len };
}

/**
 * Position et angle de l'étiquette d'une distance : au milieu du segment,
 * décalée au-dessus, toujours lisible (jamais à l'envers).
 */
export function labelPlacement(a: Point, b: Point, offset: number): { x: number; y: number; angle: number } {
  let ang = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
  if (ang > 90) ang -= 180;
  if (ang < -90) ang += 180;
  const rad = (ang * Math.PI) / 180;
  // Normale « au-dessus » du texte.
  return { x: (a.x + b.x) / 2 + Math.sin(rad) * offset, y: (a.y + b.y) / 2 - Math.cos(rad) * offset, angle: ang };
}

/** Centre de gravité d'un polygone (étiquette d'une surface). */
export function centroid(pts: Point[]): Point {
  const n = pts.length || 1;
  return { x: pts.reduce((s, p) => s + p.x, 0) / n, y: pts.reduce((s, p) => s + p.y, 0) / n };
}
