import type { InkStroke } from '@/state/types';

const r = (v: number) => Math.round(v * 100) / 100;

/** Largeur d'un point selon la pression (0,5 ≈ appui normal du stylet). */
export function pressureWidth(pressure: number, base: number): number {
  const p = Math.min(1, Math.max(0, pressure));
  return base * (0.3 + 1.1 * p);
}

/** Le tracé porte-t-il une pression exploitable (stylet) ? */
export function hasPressure(s: InkStroke): boolean {
  const ps = s.pressures;
  if (!ps || ps.length !== s.points.length || ps.length < 2) return false;
  let min = 1;
  let max = 0;
  for (const p of ps) {
    if (p < min) min = p;
    if (p > max) max = p;
  }
  // Pression constante (souris, doigt) : trait ordinaire.
  return max - min > 0.02 || (max > 0 && max < 0.98 && max !== 0.5);
}

/**
 * Contour plein d'un tracé à largeur variable (pression du stylet) : bords
 * décalés de part et d'autre de la ligne médiane lissée, extrémités arrondies.
 * Coordonnées mises à l'échelle (w × h), largeur de base en points.
 */
export function pressureOutlinePath(s: InkStroke, w: number, h: number, base: number): string {
  const raw = s.points.map(([x, y]) => [x * w, y * h] as [number, number]);
  const ps = s.pressures ?? raw.map(() => 0.5);
  if (!raw.length) return '';
  // Lissage léger (moyenne glissante) : supprime le tremblement des échantillons.
  const pts = raw.map((p, i) => {
    if (i === 0 || i === raw.length - 1) return p;
    return [(raw[i - 1][0] + 2 * p[0] + raw[i + 1][0]) / 4, (raw[i - 1][1] + 2 * p[1] + raw[i + 1][1]) / 4] as [number, number];
  });
  const rad = ps.map((p, i) => {
    const prev = ps[Math.max(0, i - 1)];
    const next = ps[Math.min(ps.length - 1, i + 1)];
    return pressureWidth((prev + 2 * p + next) / 4, base) / 2;
  });
  if (pts.length === 1) {
    const [x, y] = pts[0];
    const k = rad[0];
    return `M${r(x - k)} ${r(y)}A${r(k)} ${r(k)} 0 1 0 ${r(x + k)} ${r(y)}A${r(k)} ${r(k)} 0 1 0 ${r(x - k)} ${r(y)}Z`;
  }
  const left: [number, number][] = [];
  const right: [number, number][] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    const [x, y] = pts[i];
    left.push([x - dy * rad[i], y + dx * rad[i]]);
    right.push([x + dy * rad[i], y - dx * rad[i]]);
  }
  const end = pts.length - 1;
  let d = `M${r(left[0][0])} ${r(left[0][1])}`;
  for (let i = 1; i <= end; i++) d += `L${r(left[i][0])} ${r(left[i][1])}`;
  // Extrémité arrondie, puis retour par le bord opposé.
  d += `A${r(rad[end])} ${r(rad[end])} 0 0 0 ${r(right[end][0])} ${r(right[end][1])}`;
  for (let i = end - 1; i >= 0; i--) d += `L${r(right[i][0])} ${r(right[i][1])}`;
  d += `A${r(rad[0])} ${r(rad[0])} 0 0 0 ${r(left[0][0])} ${r(left[0][1])}Z`;
  return d;
}

/** Sépare les tracés à largeur constante (contour) et à pression (remplissage). */
export function inkPaths(strokes: InkStroke[], w: number, h: number, base: number): { stroke: string; fill: string } {
  const plain = strokes.filter((s) => !hasPressure(s));
  const pressured = strokes.filter(hasPressure);
  return {
    stroke: inkPathD(plain, w, h),
    fill: pressured.map((s) => pressureOutlinePath(s, w, h, base)).join(''),
  };
}

/**
 * Chemin SVG lissé (courbes quadratiques par points milieux) d'un ensemble de
 * tracés normalisés, mis à l'échelle (w × h) points, y vers le bas.
 */
export function inkPathD(strokes: InkStroke[], w: number, h: number): string {
  const parts: string[] = [];
  for (const s of strokes) {
    const pts = s.points.map(([x, y]) => [x * w, y * h] as const);
    if (!pts.length) continue;
    if (pts.length === 1) {
      const [x, y] = pts[0];
      parts.push(`M${r(x)} ${r(y)}L${r(x + 0.01)} ${r(y)}`);
      continue;
    }
    if (pts.length === 2) {
      parts.push(`M${r(pts[0][0])} ${r(pts[0][1])}L${r(pts[1][0])} ${r(pts[1][1])}`);
      continue;
    }
    let d = `M${r(pts[0][0])} ${r(pts[0][1])}`;
    for (let i = 1; i < pts.length - 1; i++) {
      const [x, y] = pts[i];
      const [nx, ny] = pts[i + 1];
      d += `Q${r(x)} ${r(y)} ${r((x + nx) / 2)} ${r((y + ny) / 2)}`;
    }
    const last = pts[pts.length - 1];
    d += `L${r(last[0])} ${r(last[1])}`;
    parts.push(d);
  }
  return parts.join('');
}

/** Simplifie un tracé (Ramer–Douglas–Peucker) pour alléger le modèle. */
export function simplifyPoints<T extends { x: number; y: number }>(points: T[], tolerance = 0.35): T[] {
  if (points.length <= 2) return points;
  const sqTol = tolerance * tolerance;
  const sqSegDist = (p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) => {
    let x = a.x;
    let y = a.y;
    let dx = b.x - x;
    let dy = b.y - y;
    if (dx !== 0 || dy !== 0) {
      const t = ((p.x - x) * dx + (p.y - y) * dy) / (dx * dx + dy * dy);
      if (t > 1) {
        x = b.x;
        y = b.y;
      } else if (t > 0) {
        x += dx * t;
        y += dy * t;
      }
    }
    dx = p.x - x;
    dy = p.y - y;
    return dx * dx + dy * dy;
  };
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop()!;
    let maxSq = sqTol;
    let index = -1;
    for (let i = first + 1; i < last; i++) {
      const sq = sqSegDist(points[i], points[first], points[last]);
      if (sq > maxSq) {
        index = i;
        maxSq = sq;
      }
    }
    if (index >= 0) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }
  return points.filter((_, i) => keep[i]);
}
