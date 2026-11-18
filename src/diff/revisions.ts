/**
 * Comparaison de deux révisions d'un plan (deux PDF distincts) :
 * appariement des pages par leur texte, recalage automatique des rendus,
 * superposition « ancienne en rouge / nouvelle en vert / inchangé en gris »
 * et regroupement des différences en zones numérotées.
 *
 * Les fonctions travaillent sur des tampons RGBA bruts (`Raster`) pour être
 * testables hors navigateur.
 */

export interface Raster {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/* ------------------------------------------------------------------ */
/* Appariement des pages                                               */
/* ------------------------------------------------------------------ */

export interface PagePair {
  /** Index dans l'ancienne révision (null : page nouvelle). */
  old: number | null;
  /** Index dans la nouvelle révision (null : page retirée). */
  new: number | null;
  /** Ressemblance du texte (0–1), null si l'appariement se fait par position. */
  similarity: number | null;
}

/** Mots d'une page servant à la reconnaître d'une révision à l'autre. */
export function pageSignature(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .match(/[\p{L}\p{N}][\p{L}\p{N}.,/-]*/gu);
  return new Set(words ?? []);
}

export function similarity(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 0;
  let common = 0;
  for (const w of a) if (b.has(w)) common++;
  return common / (a.size + b.size - common);
}

const MIN_SIMILARITY = 0.2;

/**
 * Apparie les pages de deux révisions en respectant leur ordre (alignement
 * de séquences pondéré par la ressemblance du texte). Sans texte exploitable
 * (plans vectorisés, scans), les pages sont appariées par position.
 */
export function matchPages(oldSigs: (Set<string> | null)[], newSigs: (Set<string> | null)[]): PagePair[] {
  const n = oldSigs.length;
  const m = newSigs.length;
  const textual = oldSigs.filter((s) => s && s.size >= 3).length >= Math.max(1, n / 2) && newSigs.filter((s) => s && s.size >= 3).length >= Math.max(1, m / 2);
  if (!textual) {
    const out: PagePair[] = [];
    for (let i = 0; i < Math.max(n, m); i++) out.push({ old: i < n ? i : null, new: i < m ? i : null, similarity: null });
    return out;
  }
  const sim = (i: number, j: number) => {
    const a = oldSigs[i];
    const b = newSigs[j];
    // Page sans texte : appariée si elle est à la même position.
    if (!a?.size || !b?.size) return i === j ? MIN_SIMILARITY : 0;
    return similarity(a, b);
  };
  // score[i][j] : meilleur total sur les i premières anciennes et j premières nouvelles.
  const score = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const sims: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: m }, (_, j) => sim(i, j)));
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const s = sims[i - 1][j - 1];
      score[i][j] = Math.max(score[i - 1][j], score[i][j - 1], s >= MIN_SIMILARITY ? score[i - 1][j - 1] + s : -Infinity);
    }
  }
  const pairs: PagePair[] = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0) {
      const s = sims[i - 1][j - 1];
      if (s >= MIN_SIMILARITY && score[i][j] === score[i - 1][j - 1] + s) {
        pairs.push({ old: i - 1, new: j - 1, similarity: s });
        i--;
        j--;
        continue;
      }
    }
    if (i > 0 && (j === 0 || score[i][j] === score[i - 1][j])) {
      pairs.push({ old: i - 1, new: null, similarity: null });
      i--;
    } else {
      pairs.push({ old: null, new: j - 1, similarity: null });
      j--;
    }
  }
  return pairs.reverse();
}

/* ------------------------------------------------------------------ */
/* Encre et recalage                                                   */
/* ------------------------------------------------------------------ */

/** Quantité d'encre par pixel (0 = papier blanc, 255 = noir). */
export function inkOf(r: Raster): Uint8Array {
  const out = new Uint8Array(r.width * r.height);
  const d = r.data;
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    const alpha = d[p + 3] / 255;
    const lum = (0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]) * alpha + 255 * (1 - alpha);
    out[i] = 255 - Math.round(lum);
  }
  return out;
}

/** Réduction par maximum (les traits fins restent visibles). */
function shrink(ink: Uint8Array, w: number, h: number, f: number): { map: Uint8Array; w: number; h: number } {
  const sw = Math.ceil(w / f);
  const sh = Math.ceil(h / f);
  const map = new Uint8Array(sw * sh);
  for (let y = 0; y < h; y++) {
    const row = ((y / f) | 0) * sw;
    for (let x = 0; x < w; x++) {
      const v = ink[y * w + x];
      const k = row + ((x / f) | 0);
      if (v > map[k]) map[k] = v;
    }
  }
  return { map, w: sw, h: sh };
}

const INK = 64;

/** Positions encrées (indices) d'une carte, sous-échantillonnées au besoin. */
function inkPoints(map: Uint8Array, limit: number): Int32Array {
  let count = 0;
  for (let i = 0; i < map.length; i++) if (map[i] > INK) count++;
  const step = Math.max(1, Math.ceil(count / limit));
  const out = new Int32Array(Math.ceil(count / step));
  let k = 0;
  let seen = 0;
  for (let i = 0; i < map.length; i++) {
    if (map[i] <= INK) continue;
    if (seen++ % step === 0 && k < out.length) out[k++] = i;
  }
  return out.subarray(0, k);
}

/** Nombre de points encrés de A retrouvés encrés dans B décalé de (dx, dy). */
function overlapScore(points: Int32Array, w: number, b: Uint8Array, bw: number, bh: number, dx: number, dy: number): number {
  let s = 0;
  for (let k = 0; k < points.length; k++) {
    const i = points[k];
    const x = (i % w) + dx;
    const y = ((i / w) | 0) + dy;
    if (x < 0 || y < 0 || x >= bw || y >= bh) continue;
    if (b[y * bw + x] > INK) s++;
  }
  return s;
}

export interface Offset {
  dx: number;
  dy: number;
}

/**
 * Décalage (en pixels) qui superpose au mieux la nouvelle révision à
 * l'ancienne : le contenu de l'ancienne en (x, y) se trouve dans la nouvelle
 * en (x + dx, y + dy). Recherche pyramidale, limitée à `maxShift` (fraction
 * de la largeur) ; un recalage qui n'améliore pas nettement la
 * superposition est ignoré (plans déjà calés).
 */
export interface InkMap {
  ink: Uint8Array;
  w: number;
  h: number;
}

export function findOffset(oldMap: InkMap, newMap: InkMap, maxShift = 0.04): Offset {
  const { w, h } = oldMap;
  const coarse = Math.max(1, Math.round(w / 320));
  const levels = [...new Set([coarse, Math.max(1, Math.round(coarse / 3)), 1])].sort((a, b) => b - a);
  let best: Offset = { dx: 0, dy: 0 };
  let radius = Math.ceil((maxShift * w) / coarse);
  let prevFactor = coarse;
  let finalScore = 0;
  let zeroScore = 0;
  for (const f of levels) {
    const a = f === 1 ? { map: oldMap.ink, w, h } : shrink(oldMap.ink, w, h, f);
    const b = f === 1 ? { map: newMap.ink, w: newMap.w, h: newMap.h } : shrink(newMap.ink, newMap.w, newMap.h, f);
    const points = inkPoints(a.map, 60000);
    if (!points.length) return { dx: 0, dy: 0 };
    const cx = Math.round((best.dx * prevFactor) / f);
    const cy = Math.round((best.dy * prevFactor) / f);
    if (f !== coarse) radius = Math.ceil(prevFactor / f) + 1;
    let bestScore = -1;
    for (let dy = cy - radius; dy <= cy + radius; dy++) {
      for (let dx = cx - radius; dx <= cx + radius; dx++) {
        const s = overlapScore(points, a.w, b.map, b.w, b.h, dx, dy);
        // À score égal, le plus petit déplacement l'emporte.
        if (s > bestScore || (s === bestScore && Math.abs(dx) + Math.abs(dy) < Math.abs(best.dx) + Math.abs(best.dy))) {
          bestScore = s;
          best = { dx, dy };
        }
      }
    }
    prevFactor = f;
    if (f === 1) {
      finalScore = bestScore;
      zeroScore = overlapScore(points, w, newMap.ink, newMap.w, newMap.h, 0, 0);
    }
  }
  if (finalScore <= zeroScore * 1.03 + 2) return { dx: 0, dy: 0 };
  return best;
}

/* ------------------------------------------------------------------ */
/* Superposition et zones                                              */
/* ------------------------------------------------------------------ */

/** Dilatation 3×3 (maximum local) : tolère l'anticrénelage et le demi-pixel. */
function dilate(ink: Uint8Array, w: number, h: number): Uint8Array {
  const tmp = new Uint8Array(ink.length);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      let v = ink[o + x];
      if (x > 0 && ink[o + x - 1] > v) v = ink[o + x - 1];
      if (x < w - 1 && ink[o + x + 1] > v) v = ink[o + x + 1];
      tmp[o + x] = v;
    }
  }
  const out = new Uint8Array(ink.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = tmp[y * w + x];
      if (y > 0 && tmp[(y - 1) * w + x] > v) v = tmp[(y - 1) * w + x];
      if (y < h - 1 && tmp[(y + 1) * w + x] > v) v = tmp[(y + 1) * w + x];
      out[y * w + x] = v;
    }
  }
  return out;
}

/** Encre de la nouvelle révision ramenée dans le repère de l'ancienne. */
function shifted(ink: Uint8Array, w: number, h: number, srcW: number, srcH: number, o: Offset): Uint8Array {
  if (!o.dx && !o.dy && w === srcW && h === srcH) return ink;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = y + o.dy;
    if (sy < 0 || sy >= srcH) continue;
    for (let x = 0; x < w; x++) {
      const sx = x + o.dx;
      if (sx >= 0 && sx < srcW) out[y * w + x] = ink[sy * srcW + sx];
    }
  }
  return out;
}

export type ZoneKind = 'added' | 'removed' | 'modified';

export interface ChangeZone {
  /** Rectangle en pixels, repère de l'ancienne révision. */
  x: number;
  y: number;
  w: number;
  h: number;
  kind: ZoneKind;
  /** Pixels ajoutés / retirés dans la zone. */
  added: number;
  removed: number;
}

export interface RevisionOverlay {
  width: number;
  height: number;
  /** RGBA : inchangé en gris, retiré en rouge, ajouté en vert. */
  pixels: Uint8ClampedArray;
  zones: ChangeZone[];
  added: number;
  removed: number;
  /** Part de la page modifiée (0–1). */
  changedRatio: number;
}

export const REMOVED_RGB = [225, 29, 72] as const;
export const ADDED_RGB = [5, 150, 105] as const;
/** Seuil d'encre d'une différence franche (ignore l'anticrénelage). */
const CHANGE = 96;

/**
 * Superpose deux rendus (même largeur) : la nouvelle révision est recalée de
 * `offset`. Les différences sont regroupées en zones (cellules voisines
 * réunies), triées dans l'ordre de lecture.
 */
export function overlayRevisions(oldR: Raster, newR: Raster, offset: Offset = { dx: 0, dy: 0 }, opts: { oldInk?: Uint8Array; newInk?: Uint8Array } = {}): RevisionOverlay {
  const w = oldR.width;
  const h = oldR.height;
  const a = opts.oldInk ?? inkOf(oldR);
  const b = shifted(opts.newInk ?? inkOf(newR), w, h, newR.width, newR.height, offset);
  const da = dilate(a, w, h);
  const db = dilate(b, w, h);
  const pixels = new Uint8ClampedArray(w * h * 4);
  const cell = Math.max(4, Math.round(Math.max(w, h) / 360));
  const cw = Math.ceil(w / cell);
  const ch = Math.ceil(h / cell);
  const cellAdded = new Uint32Array(cw * ch);
  const cellRemoved = new Uint32Array(cw * ch);
  let added = 0;
  let removed = 0;
  for (let y = 0; y < h; y++) {
    const crow = ((y / cell) | 0) * cw;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const ia = a[i];
      const ib = b[i];
      const common = Math.min(ia, ib);
      // Différence franche seulement si l'autre révision n'a presque pas
      // d'encre autour : un trait fin recalé au demi-pixel près s'étale sur
      // deux pixels moitié moins foncés, ce n'est pas une modification.
      const gone = Math.max(0, ia - 2 * db[i]);
      const come = Math.max(0, ib - 2 * da[i]);
      let r = 255 - common * 0.62;
      let g = r;
      let bl = r;
      if (gone > come) {
        const t = gone / 255;
        r = r * (1 - t) + REMOVED_RGB[0] * t;
        g = g * (1 - t) + REMOVED_RGB[1] * t;
        bl = bl * (1 - t) + REMOVED_RGB[2] * t;
        if (gone > CHANGE) {
          removed++;
          cellRemoved[crow + ((x / cell) | 0)]++;
        }
      } else if (come > 0) {
        const t = come / 255;
        r = r * (1 - t) + ADDED_RGB[0] * t;
        g = g * (1 - t) + ADDED_RGB[1] * t;
        bl = bl * (1 - t) + ADDED_RGB[2] * t;
        if (come > CHANGE) {
          added++;
          cellAdded[crow + ((x / cell) | 0)]++;
        }
      }
      const p = i * 4;
      pixels[p] = r;
      pixels[p + 1] = g;
      pixels[p + 2] = bl;
      pixels[p + 3] = 255;
    }
  }
  return { width: w, height: h, pixels, zones: groupZones(cellAdded, cellRemoved, cw, ch, cell, w, h), added, removed, changedRatio: (added + removed) / (w * h) };
}

/** Cellules modifiées voisines (à deux cellules près) réunies en zones. */
function groupZones(cellAdded: Uint32Array, cellRemoved: Uint32Array, cw: number, ch: number, cell: number, w: number, h: number): ChangeZone[] {
  const minPixels = Math.max(3, Math.round(cell / 2));
  const hot = new Uint8Array(cw * ch);
  for (let i = 0; i < hot.length; i++) hot[i] = cellAdded[i] + cellRemoved[i] >= minPixels ? 1 : 0;
  const label = new Int32Array(cw * ch).fill(-1);
  const zones: ChangeZone[] = [];
  const reach = 2;
  const stack: number[] = [];
  for (let start = 0; start < hot.length; start++) {
    if (!hot[start] || label[start] >= 0) continue;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    let add = 0;
    let rem = 0;
    label[start] = zones.length;
    stack.push(start);
    while (stack.length) {
      const k = stack.pop()!;
      const cx = k % cw;
      const cy = (k / cw) | 0;
      x0 = Math.min(x0, cx);
      y0 = Math.min(y0, cy);
      x1 = Math.max(x1, cx);
      y1 = Math.max(y1, cy);
      add += cellAdded[k];
      rem += cellRemoved[k];
      for (let ny = Math.max(0, cy - reach); ny <= Math.min(ch - 1, cy + reach); ny++) {
        for (let nx = Math.max(0, cx - reach); nx <= Math.min(cw - 1, cx + reach); nx++) {
          const n = ny * cw + nx;
          if (hot[n] && label[n] < 0) {
            label[n] = zones.length;
            stack.push(n);
          }
        }
      }
    }
    const x = x0 * cell;
    const y = y0 * cell;
    zones.push({
      x,
      y,
      w: Math.min(w, (x1 + 1) * cell) - x,
      h: Math.min(h, (y1 + 1) * cell) - y,
      kind: add > rem * 4 ? 'added' : rem > add * 4 ? 'removed' : 'modified',
      added: add,
      removed: rem,
    });
  }
  return sortZones(zones, cell * 8).slice(0, 300);
}

/** Ordre de lecture : par bandes horizontales, puis de gauche à droite. */
function sortZones(zones: ChangeZone[], band: number): ChangeZone[] {
  return zones.sort((p, q) => Math.floor(p.y / band) - Math.floor(q.y / band) || p.x - q.x);
}

type Box = { x: number; y: number; w: number; h: number };

const touches = (a: Box, b: Box, pad: number) =>
  a.x - pad < b.x + b.w && b.x - pad < a.x + a.w && a.y - pad < b.y + b.h && b.y - pad < a.y + a.h;

/**
 * Élargit les zones aux mots modifiés qu'elles touchent (une cote « 7718 »
 * devenue « 7720 » est entourée en entier, pas seulement « 20 ») ; un mot
 * modifié hors de toute zone en crée une. Les zones qui se chevauchent
 * ensuite sont réunies. Rectangles en pixels, repère de l'ancienne révision.
 */
export function mergeTextChanges(zones: ChangeZone[], words: { rects: Box[]; kind: ZoneKind }[], pad = 2): ChangeZone[] {
  let out = zones.map((z) => ({ ...z }));
  const unite = (z: Box, r: Box) => {
    const x1 = Math.max(z.x + z.w, r.x + r.w);
    const y1 = Math.max(z.y + z.h, r.y + r.h);
    z.x = Math.min(z.x, r.x);
    z.y = Math.min(z.y, r.y);
    z.w = x1 - z.x;
    z.h = y1 - z.y;
  };
  for (const word of words) {
    if (!word.rects.length) continue;
    const box: ChangeZone = { ...word.rects[0], kind: word.kind, added: 0, removed: 0 };
    for (const r of word.rects) unite(box, r);
    const hit = out.filter((z) => word.rects.some((r) => touches(z, r, pad)));
    if (!hit.length) out.push({ ...box, x: box.x - pad, y: box.y - pad, w: box.w + pad * 2, h: box.h + pad * 2 });
    else for (const z of hit) unite(z, { x: box.x - pad, y: box.y - pad, w: box.w + pad * 2, h: box.h + pad * 2 });
  }
  // Réunion des zones qui se chevauchent désormais.
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < out.length && !merged; i++) {
      for (let j = i + 1; j < out.length; j++) {
        if (!touches(out[i], out[j], 0)) continue;
        const a = out[i];
        const b = out[j];
        unite(a, b);
        a.added += b.added;
        a.removed += b.removed;
        a.kind = a.kind === b.kind ? a.kind : 'modified';
        out = out.filter((_, k) => k !== j);
        merged = true;
        break;
      }
    }
  }
  // Bandes de lecture : trois fois la hauteur médiane des zones.
  const heights = out.map((z) => Math.min(z.h, 60)).sort((a, b) => a - b);
  const band = Math.max(12, 3 * (heights[heights.length >> 1] ?? 4));
  return sortZones(out, band);
}

/* ------------------------------------------------------------------ */
/* Nuage de révision                                                   */
/* ------------------------------------------------------------------ */

/**
 * Contour « nuage » (arcs vers l'extérieur) inscrit dans `rect`, en
 * coordonnées SVG (y vers le bas). Les arcs sont des demi-cercles approchés
 * par des Bézier cubiques (compris par pdf-lib et le navigateur).
 */
export function cloudPath(rect: { x: number; y: number; w: number; h: number }, bump?: number): string {
  const r = bump ?? Math.max(2.5, Math.min(7, Math.min(rect.w, rect.h) / 7));
  const x0 = rect.x + r;
  const y0 = rect.y + r;
  const x1 = rect.x + Math.max(r * 2, rect.w - r);
  const y1 = rect.y + Math.max(r * 2, rect.h - r);
  const corners: [number, number][] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  const k = 4 / 3;
  const fmt = (v: number) => (Math.round(v * 100) / 100).toString();
  let d = `M${fmt(x0)} ${fmt(y0)}`;
  for (let e = 0; e < 4; e++) {
    const [ax, ay] = corners[e];
    const [bx, by] = corners[(e + 1) % 4];
    const len = Math.hypot(bx - ax, by - ay);
    // Arcs jamais plus grands que `r` : le nuage reste dans son rectangle.
    const n = Math.max(1, Math.ceil(len / (2 * r) - 0.01));
    const ux = (bx - ax) / len;
    const uy = (by - ay) / len;
    // Normale extérieure (parcours horaire, y vers le bas).
    const nx = uy;
    const ny = -ux;
    const half = len / n / 2;
    for (let s = 0; s < n; s++) {
      const px = ax + ((bx - ax) * s) / n;
      const py = ay + ((by - ay) * s) / n;
      const qx = ax + ((bx - ax) * (s + 1)) / n;
      const qy = ay + ((by - ay) * (s + 1)) / n;
      d += ` C${fmt(px + nx * half * k)} ${fmt(py + ny * half * k)} ${fmt(qx + nx * half * k)} ${fmt(qy + ny * half * k)} ${fmt(qx)} ${fmt(qy)}`;
    }
  }
  return `${d} Z`;
}
