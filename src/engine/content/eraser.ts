/**
 * Effacement natif de glyphes dans un flux de contenu PDF.
 *
 * Le flux est rejoué avec l'état graphique (q/Q, cm) et l'état texte (BT, Tf,
 * Tm, Td, Tc, Tw, Tz, Ts…) afin de connaître la position de chaque glyphe en
 * espace utilisateur. Les glyphes dont le centre tombe dans une zone cible
 * sont retirés et remplacés, dans un opérateur TJ, par un décalage égal à
 * leur avance : le texte qui suit garde exactement sa position.
 *
 * Le reste du flux est recopié octet pour octet. Les XObjects Form sont
 * traités récursivement (copie modifiée, jamais l'original partagé).
 */
import { PDFDict, PDFName, PDFNumber, PDFArray, PDFRef, PDFStream, type PDFContext, type PDFObject } from 'pdf-lib';
import { decodeCodes, encodeCodes, fontMetrics, type FontMetrics } from './fontMetrics';
import { formatNumber, hexString, isName, isString, num, scanContent, type Operand } from './lexer';

export type Mat = [number, number, number, number, number, number];
export type Box = [number, number, number, number];

export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

/** m1 puis m2 (convention PDF : vecteur ligne × matrice). */
export function mul(m1: Mat, m2: Mat): Mat {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}

export function apply(m: Mat, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export interface EraseTarget {
  id: string;
  /** Zones en espace utilisateur PDF [x0, y0, x1, y1]. */
  rects: Box[];
  /** `text` : remplacement d'un bloc ; `redact` : caviardage (images et tracés signalés). */
  kind: 'text' | 'redact';
}

export interface EraseReport {
  erased: Map<string, number>;
  /** Cibles touchées par du texte impossible à analyser (police, encodage). */
  unsupported: Set<string>;
  /** Cibles de caviardage recouvrant une image. */
  imageHits: Set<string>;
  /** Cibles de caviardage recouvrant des tracés vectoriels. */
  vectorHits: Set<string>;
}

export interface EraseOutput extends EraseReport {
  bytes: Uint8Array;
  changed: boolean;
}

export interface EraseContext {
  ctx: PDFContext;
  resources: PDFDict | undefined;
  targets: EraseTarget[];
  /** Enregistre une copie modifiée d'un XObject Form et renvoie son nouveau nom. */
  registerForm: (resources: PDFDict, original: PDFStream, content: Uint8Array) => string;
  depth?: number;
  initialCtm?: Mat;
  /** Couleur de remplissage héritée (XObject Form). */
  initialFill?: string | null;
  fontCache?: Map<PDFObject, FontMetrics>;
  report?: EraseReport;
  /**
   * Sonde (lecture seule) : appelée pour chaque opération d'affichage de texte,
   * avec sa position en espace utilisateur et sa couleur de remplissage.
   * Les XObjects Form sont alors parcourus même hors des cibles.
   */
  onText?: (run: TextProbe) => void;
}

/** Texte affiché par une opération : ligne de base, étendue et couleur. */
export interface TextProbe {
  /** Origine (espace utilisateur). */
  x0: number;
  y0: number;
  /** Fin de l'opération (NaN si les largeurs de la police sont inconnues). */
  x1: number;
  y1: number;
  /** Corps apparent (pt). */
  size: number;
  /** Couleur de remplissage #RRGGBB, ou null si l'espace colorimétrique est inconnu. */
  color: string | null;
  /** Mode de rendu du texte (Tr) : 3 = invisible. */
  mode: number;
  /** Nom de la police (BaseFont, préfixe de sous-ensemble compris), '' si inconnue. */
  font: string;
  /** Référence de l'objet police (« 12 0 R »), '' si inconnue : réutilisation de la police incorporée. */
  fontRef: string;
  /** Approche Tc apparente (pt, échelle horizontale et CTM comprises). */
  tc: number;
  /** Espacement des mots Tw apparent (pt), 0 si la police n'y est pas sensible (CID). */
  tw: number;
}

interface GState {
  ctm: Mat;
  tc: number;
  tw: number;
  th: number;
  tl: number;
  tfs: number;
  rise: number;
  font: FontMetrics | null;
  /** Remplissage par motif (Pattern) : peut contenir images ou texte. */
  patternFill: boolean;
  /** Couleur de remplissage courante (#RRGGBB) ; null : inconnue. */
  fill: string | null;
  /** Composantes de l'espace de remplissage (1 gris, 3 RVB, 4 CMJN, 0 inconnu). */
  fillN: number;
  /** Mode de rendu du texte (Tr). */
  tr: number;
}

const hex2 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0').toUpperCase();

/** Couleur #RRGGBB depuis des composantes gris / RVB / CMJN. */
export function colorFromComponents(c: number[]): string | null {
  if (c.length === 1) return `#${hex2(c[0])}${hex2(c[0])}${hex2(c[0])}`;
  if (c.length === 3) return `#${hex2(c[0])}${hex2(c[1])}${hex2(c[2])}`;
  if (c.length === 4) {
    const [C, M, Y, K] = c;
    return `#${hex2((1 - C) * (1 - K))}${hex2((1 - M) * (1 - K))}${hex2((1 - Y) * (1 - K))}`;
  }
  return null;
}

function inBox(b: Box, x: number, y: number, pad = 0.5): boolean {
  return x >= b[0] - pad && x <= b[2] + pad && y >= b[1] - pad && y <= b[3] + pad;
}

function boxesIntersect(a: Box, b: Box): boolean {
  return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
}

function transformBox(m: Mat, x0: number, y0: number, x1: number, y1: number): Box {
  const pts = [apply(m, x0, y0), apply(m, x1, y0), apply(m, x0, y1), apply(m, x1, y1)];
  return [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
}

function lookup(ctx: PDFContext, obj: PDFObject | undefined): PDFObject | undefined {
  return obj instanceof PDFRef ? ctx.lookup(obj) : obj;
}

function subDict(ctx: PDFContext, parent: PDFDict | undefined, key: string): PDFDict | undefined {
  if (!parent) return undefined;
  const o = lookup(ctx, parent.get(PDFName.of(key)));
  return o instanceof PDFDict ? o : undefined;
}

export function emptyReport(): EraseReport {
  return { erased: new Map(), unsupported: new Set(), imageHits: new Set(), vectorHits: new Set() };
}

/** Décode le contenu d'un flux (filtres standard). */
export type StreamDecoder = (stream: PDFStream) => Uint8Array;

let decoder: StreamDecoder | null = null;
export function setStreamDecoder(d: StreamDecoder): void {
  decoder = d;
}

/**
 * Efface les glyphes situés dans les cibles. Renvoie le flux réécrit et un
 * rapport par cible.
 */
export function eraseInContent(content: Uint8Array, ec: EraseContext): EraseOutput {
  const { ctx, targets } = ec;
  const report = ec.report ?? emptyReport();
  const fontCache = ec.fontCache ?? new Map<PDFObject, FontMetrics>();
  const depth = ec.depth ?? 0;
  /** Remplacements (plages d'octets d'opérations), dans l'ordre du flux. */
  const replacements: { start: number; end: number; text: string }[] = [];
  const textTargets = targets.filter((t) => t.kind === 'text' || t.kind === 'redact');
  const redactTargets = targets.filter((t) => t.kind === 'redact');

  const stack: GState[] = [];
  let gs: GState = {
    ctm: ec.initialCtm ?? IDENTITY,
    tc: 0,
    tw: 0,
    th: 1,
    tl: 0,
    tfs: 0,
    rise: 0,
    font: null,
    patternFill: false,
    fill: ec.initialFill === undefined ? '#000000' : ec.initialFill,
    fillN: 1,
    tr: 0,
  };
  const probe = ec.onText;

  /** Composantes d'un espace colorimétrique nommé (ressources de la page comprises). */
  const colorSpaceN = (name: string): number => {
    if (name === 'DeviceGray' || name === 'G' || name === 'CalGray') return 1;
    if (name === 'DeviceRGB' || name === 'RGB' || name === 'CalRGB') return 3;
    if (name === 'DeviceCMYK' || name === 'CMYK') return 4;
    const spaces = subDict(ctx, ec.resources, 'ColorSpace');
    const cs = lookup(ctx, spaces?.get(PDFName.of(name)));
    if (cs instanceof PDFArray && cs.size() > 0) {
      const family = lookup(ctx, cs.get(0));
      const fam = family instanceof PDFName ? family.decodeText() : '';
      if (fam === 'ICCBased') {
        const stream = lookup(ctx, cs.get(1));
        const n = stream instanceof PDFStream ? lookup(ctx, stream.dict.get(PDFName.of('N'))) : undefined;
        return n instanceof PDFNumber ? n.asNumber() : 0;
      }
      if (fam === 'CalRGB') return 3;
      if (fam === 'CalGray') return 1;
    } else if (cs instanceof PDFName) return colorSpaceN(cs.decodeText());
    return 0;
  };
  let tm: Mat = IDENTITY;
  let tlm: Mat = IDENTITY;
  let posKnown = true;
  let pathBox: Box | null = null;
  /** Le tracé courant est-il un unique rectangle (`re`) ? */
  let pathIsRect = false;

  const addPathPoint = (x: number, y: number) => {
    const [px, py] = apply(gs.ctm, x, y);
    pathBox = pathBox ? [Math.min(pathBox[0], px), Math.min(pathBox[1], py), Math.max(pathBox[2], px), Math.max(pathBox[3], py)] : [px, py, px, py];
  };

  const fontFor = (name: string): FontMetrics | null => {
    const fonts = subDict(ctx, ec.resources, 'Font');
    const raw = fonts?.get(PDFName.of(name));
    const dictObj = lookup(ctx, raw);
    if (!(dictObj instanceof PDFDict)) return null;
    const key = raw ?? dictObj;
    let m = fontCache.get(key);
    if (!m) {
      m = { ...fontMetrics(ctx, dictObj), ref: raw instanceof PDFRef ? raw.toString() : '' };
      fontCache.set(key, m);
    }
    return m;
  };

  const targetAt = (x: number, y: number): EraseTarget | null => {
    for (const t of textTargets) for (const r of t.rects) if (inBox(r, x, y)) return t;
    return null;
  };

  const lineNearTargets = (originX: number, originY: number, size: number): EraseTarget[] =>
    textTargets.filter((t) => t.rects.some((r) => originY >= r[1] - size && originY <= r[3] + size && (Number.isNaN(originX) || (originX >= r[0] - size * 20 && originX <= r[2] + size))));

  /** Traite une opération d'affichage ; renvoie le TJ de remplacement si des glyphes sont effacés. */
  const show = (items: Operand[]): string | null => {
    const font = gs.font;
    const textM = mul([gs.tfs * gs.th, 0, 0, gs.tfs, 0, gs.rise], mul(tm, gs.ctm));
    const [ox, oy] = apply(textM, 0, 0);
    const size = Math.abs(gs.tfs) * Math.hypot(gs.ctm[2], gs.ctm[3]) || 1;
    const sizeApparent = Math.hypot(textM[2], textM[3]) || size;
    // Échelle apparente d'une unité de texte (pour Tc / Tw).
    const unit = (Math.hypot(textM[0], textM[1]) || sizeApparent) / (Math.abs(gs.tfs * gs.th) || 1);
    const emit = (x1: number, y1: number) =>
      probe?.({
        x0: ox,
        y0: oy,
        x1,
        y1,
        size: sizeApparent,
        color: gs.fill,
        mode: gs.tr,
        font: gs.font?.name ?? '',
        fontRef: gs.font?.ref ?? '',
        tc: gs.tc * gs.th * unit,
        tw: gs.font && gs.font.bytesPerCode === 1 ? gs.tw * gs.th * unit : 0,
      });
    if (!font || !font.supported || gs.tfs === 0 || gs.th === 0 || !posKnown) {
      for (const t of lineNearTargets(posKnown ? ox : Number.NaN, oy, size)) report.unsupported.add(t.id);
      if (posKnown) emit(Number.NaN, Number.NaN);
      posKnown = false;
      return null;
    }
    const out: (Uint8Array | number)[] = [];
    let kept: number[] = [];
    let removedTx = 0;
    let erasedHere = 0;
    const flushKept = () => {
      if (kept.length) out.push(encodeCodes(kept, font.bytesPerCode));
      kept = [];
    };
    const flushRemoved = () => {
      if (removedTx !== 0) {
        flushKept();
        const n = (-removedTx * 1000) / (gs.tfs * gs.th);
        const last = out[out.length - 1];
        if (typeof last === 'number') out[out.length - 1] = last + n;
        else out.push(n);
      }
      removedTx = 0;
    };
    const midY = (font.ascent + font.descent) / 2;
    for (const item of items) {
      if (typeof item === 'number') {
        flushRemoved();
        flushKept();
        const tx = (-item / 1000) * gs.tfs * gs.th;
        tm = mul([1, 0, 0, 1, tx, 0], tm);
        const last = out[out.length - 1];
        if (typeof last === 'number') out[out.length - 1] = last + item;
        else out.push(item);
        continue;
      }
      if (!isString(item)) continue;
      for (const code of decodeCodes(item.bytes, font.bytesPerCode)) {
        const w0 = font.width(code);
        if (!Number.isFinite(w0)) {
          for (const t of lineNearTargets(Number.NaN, oy, size)) report.unsupported.add(t.id);
          emit(Number.NaN, Number.NaN);
          posKnown = false;
          return null;
        }
        const trm = mul([gs.tfs * gs.th, 0, 0, gs.tfs, 0, gs.rise], mul(tm, gs.ctm));
        const [cx, cy] = apply(trm, w0 / 2, midY);
        const tx = (w0 * gs.tfs + gs.tc + (font.isWordSpace(code) ? gs.tw : 0)) * gs.th;
        const hit = targetAt(cx, cy);
        if (hit) {
          report.erased.set(hit.id, (report.erased.get(hit.id) ?? 0) + 1);
          removedTx += tx;
          erasedHere++;
        } else {
          flushRemoved();
          kept.push(code);
        }
        tm = mul([1, 0, 0, 1, tx, 0], tm);
      }
    }
    if (probe) {
      const [ex, ey] = apply(mul([gs.tfs * gs.th, 0, 0, gs.tfs, 0, gs.rise], mul(tm, gs.ctm)), 0, 0);
      emit(ex, ey);
    }
    if (!erasedHere) return null;
    flushRemoved();
    flushKept();
    const parts = out.map((p) => (typeof p === 'number' ? formatNumber(p) : hexString(p)));
    return `[${parts.join(' ')}] TJ`;
  };

  // Les tracés ne comptent que pour le caviardage : sinon, aucun calcul.
  const trackPaths = redactTargets.length > 0;

  scanContent(content, (op, operands, start, end) => {
    switch (op) {
      case 'q':
        stack.push({ ...gs });
        break;
      case 'Q':
        if (stack.length) gs = stack.pop()!;
        break;
      case 'cm':
        if (operands.length >= 6) gs.ctm = mul(operands.slice(0, 6).map((v) => num(v)) as Mat, gs.ctm);
        break;
      case 'BT':
        tm = IDENTITY;
        tlm = IDENTITY;
        posKnown = true;
        break;
      case 'Tf':
        gs.font = isName(operands[0]) ? fontFor(operands[0].value) : null;
        gs.tfs = num(operands[1], 0);
        break;
      case 'Tc':
        gs.tc = num(operands[0]);
        break;
      case 'Tw':
        gs.tw = num(operands[0]);
        break;
      case 'Tz':
        gs.th = num(operands[0], 100) / 100;
        break;
      case 'TL':
        gs.tl = num(operands[0]);
        break;
      case 'Ts':
        gs.rise = num(operands[0]);
        break;
      case 'Td':
      case 'TD': {
        const tx = num(operands[0]);
        const ty = num(operands[1]);
        if (op === 'TD') gs.tl = -ty;
        tlm = mul([1, 0, 0, 1, tx, ty], tlm);
        tm = tlm;
        posKnown = true;
        break;
      }
      case 'Tm':
        if (operands.length >= 6) {
          tlm = operands.slice(0, 6).map((v) => num(v)) as Mat;
          tm = tlm;
          posKnown = true;
        }
        break;
      case 'T*':
        tlm = mul([1, 0, 0, 1, 0, -gs.tl], tlm);
        tm = tlm;
        posKnown = true;
        break;
      case 'Tj':
      case 'TJ': {
        const items = op === 'Tj' ? [operands[0]] : Array.isArray(operands[0]) ? (operands[0] as Operand[]) : [];
        const r = show(items);
        if (r) replacements.push({ start, end, text: r });
        break;
      }
      case "'":
      case '"': {
        let prefix = '';
        let str: Operand;
        if (op === '"') {
          gs.tw = num(operands[0]);
          gs.tc = num(operands[1]);
          str = operands[2];
          prefix = `${formatNumber(gs.tw)} Tw ${formatNumber(gs.tc)} Tc `;
        } else str = operands[0];
        tlm = mul([1, 0, 0, 1, 0, -gs.tl], tlm);
        tm = tlm;
        posKnown = true;
        const r = show([str]);
        if (r) replacements.push({ start, end, text: `${prefix}T* ${r}` });
        break;
      }
      case 'm':
      case 'l':
        pathIsRect = false;
        if (!trackPaths) break;
        addPathPoint(num(operands[0]), num(operands[1]));
        break;
      case 'c':
        pathIsRect = false;
        if (!trackPaths) break;
        for (let k = 0; k + 1 < operands.length; k += 2) addPathPoint(num(operands[k]), num(operands[k + 1]));
        break;
      case 'v':
      case 'y':
        pathIsRect = false;
        if (!trackPaths) break;
        addPathPoint(num(operands[0]), num(operands[1]));
        addPathPoint(num(operands[2]), num(operands[3]));
        break;
      case 're': {
        if (!trackPaths) break;
        const [x, y, w, h] = operands.slice(0, 4).map((v) => num(v));
        pathIsRect = pathBox === null;
        addPathPoint(x, y);
        addPathPoint(x + w, y + h);
        break;
      }
      case 'cs': {
        const name = isName(operands[0]) ? operands[0].value : '';
        gs.patternFill = name === 'Pattern';
        gs.fillN = name === 'Pattern' ? 0 : colorSpaceN(name);
        // Couleur initiale de l'espace : noir.
        gs.fill = gs.fillN === 4 ? '#000000' : gs.fillN ? '#000000' : null;
        break;
      }
      case 'sc':
      case 'scn': {
        if (operands.length && isName(operands[operands.length - 1])) {
          gs.patternFill = true;
          gs.fill = null;
          break;
        }
        const comps = operands.filter((o): o is number => typeof o === 'number');
        gs.fill = gs.fillN && comps.length === gs.fillN ? colorFromComponents(comps) : null;
        break;
      }
      case 'g':
      case 'rg':
      case 'k': {
        gs.patternFill = false;
        const comps = operands.filter((o): o is number => typeof o === 'number');
        gs.fillN = op === 'g' ? 1 : op === 'rg' ? 3 : 4;
        gs.fill = colorFromComponents(comps.slice(0, gs.fillN));
        break;
      }
      case 'Tr':
        gs.tr = num(operands[0]);
        break;
      case 'S':
      case 's':
      case 'f':
      case 'F':
      case 'f*':
      case 'B':
      case 'B*':
      case 'b':
      case 'b*':
        // Un rectangle uniforme (fond, cadre, aplat) ne porte aucune
        // information sous un masque : inutile de recomposer la page en image.
        if (pathBox && !(pathIsRect && !gs.patternFill)) {
          for (const t of redactTargets) if (t.rects.some((r) => boxesIntersect(r, pathBox!))) report.vectorHits.add(t.id);
        }
        pathBox = null;
        pathIsRect = false;
        break;
      case 'n':
        pathBox = null;
        pathIsRect = false;
        break;
      case 'BI': {
        const box = transformBox(gs.ctm, 0, 0, 1, 1);
        for (const t of redactTargets) if (t.rects.some((r) => boxesIntersect(r, box))) report.imageHits.add(t.id);
        break;
      }
      case 'sh': {
        for (const t of redactTargets) report.vectorHits.add(t.id);
        break;
      }
      case 'Do': {
        if (!isName(operands[0])) break;
        const name = operands[0].value;
        const xobjects = subDict(ctx, ec.resources, 'XObject');
        const xo = lookup(ctx, xobjects?.get(PDFName.of(name)));
        if (!(xo instanceof PDFStream)) break;
        const subtype = lookup(ctx, xo.dict.get(PDFName.of('Subtype')));
        const isForm = subtype instanceof PDFName && subtype.asString() === '/Form';
        if (!isForm) {
          const box = transformBox(gs.ctm, 0, 0, 1, 1);
          for (const t of redactTargets) if (t.rects.some((r) => boxesIntersect(r, box))) report.imageHits.add(t.id);
          break;
        }
        const matrixObj = lookup(ctx, xo.dict.get(PDFName.of('Matrix')));
        const matrix: Mat =
          matrixObj instanceof PDFArray && matrixObj.size() === 6
            ? (Array.from({ length: 6 }, (_, k) => {
                const v = lookup(ctx, matrixObj.get(k));
                return v instanceof PDFNumber ? v.asNumber() : 0;
              }) as Mat)
            : IDENTITY;
        const formCtm = mul(matrix, gs.ctm);
        const bboxObj = lookup(ctx, xo.dict.get(PDFName.of('BBox')));
        if (bboxObj instanceof PDFArray && bboxObj.size() === 4) {
          const b = Array.from({ length: 4 }, (_, k) => {
            const v = lookup(ctx, bboxObj.get(k));
            return v instanceof PDFNumber ? v.asNumber() : 0;
          });
          const box = transformBox(formCtm, b[0], b[1], b[2], b[3]);
          if (!probe && !targets.some((t) => t.rects.some((r) => boxesIntersect(r, box)))) break;
        }
        if (depth >= 4 || !decoder) {
          for (const t of targets) report.unsupported.add(t.id);
          break;
        }
        const formResources = subDict(ctx, xo.dict, 'Resources') ?? ec.resources;
        let formContent: Uint8Array;
        try {
          formContent = decoder(xo);
        } catch {
          for (const t of targets) report.unsupported.add(t.id);
          break;
        }
        const res = eraseInContent(formContent, {
          ...ec,
          resources: formResources,
          depth: depth + 1,
          initialCtm: formCtm,
          initialFill: gs.fill,
          fontCache,
          report,
        });
        if (res.changed && ec.resources) {
          const newName = ec.registerForm(ec.resources, xo, res.bytes);
          replacements.push({ start, end, text: `/${newName} Do` });
        }
        break;
      }
      default:
        break;
    }
  });

  if (!replacements.length) return { ...report, bytes: content, changed: false };
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let cursor = 0;
  for (const r of replacements) {
    chunks.push(content.subarray(cursor, r.start));
    chunks.push(enc.encode(`\n${r.text}\n`));
    cursor = r.end;
  }
  chunks.push(content.subarray(cursor));
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.length;
  }
  return { ...report, bytes, changed: true };
}
