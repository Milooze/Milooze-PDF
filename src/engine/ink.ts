import type { InkStroke } from '@/state/types';

const r = (v: number) => Math.round(v * 100) / 100;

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
export function simplifyPoints(points: { x: number; y: number }[], tolerance = 0.35): { x: number; y: number }[] {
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
