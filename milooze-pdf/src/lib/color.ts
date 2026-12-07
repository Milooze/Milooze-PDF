export interface RGB {
  r: number;
  g: number;
  b: number;
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function hexToRgb(hex: string): RGB {
  let h = hex.trim().replace(/^#/, '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (!/^[0-9a-f]{6}$/i.test(h)) return { r: 0, g: 0, b: 0 };
  const n = parseInt(h, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function rgbToHex({ r, g, b }: RGB): string {
  const to = (v: number) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`;
}

export function isValidHex(hex: string): boolean {
  return /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex.trim());
}

export function normalizeHex(hex: string): string {
  return rgbToHex(hexToRgb(hex));
}

/** Composantes 0–1 pour pdf-lib. */
export function hexToUnit(hex: string): [number, number, number] {
  const { r, g, b } = hexToRgb(hex);
  return [r / 255, g / 255, b / 255];
}

export function relativeLuminance({ r, g, b }: RGB): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function colorDistance(a: RGB, b: RGB): number {
  return Math.sqrt((a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2);
}

export function withAlpha(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  return `rgb(${r} ${g} ${b} / ${clamp(alpha, 0, 1)})`;
}

/**
 * Estime la couleur de fond et la couleur d'encre d'une zone d'un canvas rendu.
 * Fond = couleur la plus fréquente (quantifiée) ; encre = pixel le plus éloigné
 * du fond parmi les pixels suffisamment contrastés, moyenné pour lisser
 * l'anticrénelage.
 */
export function sampleRegionColors(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
): { background: string; ink: string } | null {
  const cw = ctx.canvas.width;
  const ch = ctx.canvas.height;
  const x0 = clamp(Math.floor(x), 0, cw - 1);
  const y0 = clamp(Math.floor(y), 0, ch - 1);
  const x1 = clamp(Math.ceil(x + w), x0 + 1, cw);
  const y1 = clamp(Math.ceil(y + h), y0 + 1, ch);
  let data: Uint8ClampedArray;
  try {
    data = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
  } catch {
    return null;
  }
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  const step = Math.max(1, Math.floor(Math.sqrt(data.length / 4 / 40000)));
  for (let i = 0; i < data.length; i += 4 * step) {
    const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
    const bucket = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    bucket.n++;
    bucket.r += data[i];
    bucket.g += data[i + 1];
    bucket.b += data[i + 2];
    buckets.set(key, bucket);
  }
  let bg: RGB = { r: 255, g: 255, b: 255 };
  let best = -1;
  for (const b of buckets.values()) {
    if (b.n > best) {
      best = b.n;
      bg = { r: b.r / b.n, g: b.g / b.n, b: b.b / b.n };
    }
  }
  const candidates: { d: number; c: RGB }[] = [];
  for (let i = 0; i < data.length; i += 4 * step) {
    const c = { r: data[i], g: data[i + 1], b: data[i + 2] };
    const d = colorDistance(c, bg);
    if (d > 60) candidates.push({ d, c });
  }
  let ink: RGB = relativeLuminance(bg) > 0.4 ? { r: 17, g: 24, b: 39 } : { r: 245, g: 245, b: 245 };
  if (candidates.length) {
    candidates.sort((a, b) => b.d - a.d);
    const top = candidates.slice(0, Math.max(3, Math.ceil(candidates.length * 0.2)));
    const sum = top.reduce((acc, { c }) => ({ r: acc.r + c.r, g: acc.g + c.g, b: acc.b + c.b }), { r: 0, g: 0, b: 0 });
    ink = { r: sum.r / top.length, g: sum.g / top.length, b: sum.b / top.length };
  }
  return { background: rgbToHex(bg), ink: rgbToHex(ink) };
}
