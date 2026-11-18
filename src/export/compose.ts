/**
 * Composition du PDF final avec pdf-lib.
 *
 * Pour chaque page du modèle : copie de la page source (ou recomposition en
 * image si la source est chiffrée / illisible par pdf-lib), dessin des
 * éléments dans l'espace affiché de la page via une matrice de transformation,
 * rotation et recadrage, image de marque, puis traitements de document
 * (OCR, compression, PDF/A).
 */
import {
  BlendMode,
  LineCapStyle,
  LineJoinStyle,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFString,
  closePath,
  concatTransformationMatrix,
  degrees,
  fill,
  lineTo,
  moveTo,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setFillingRgbColor,
  setLineCap,
  setLineJoin,
  setLineWidth,
  setStrokingRgbColor,
  stroke,
  type PDFImage,
  type PDFPage,
} from 'pdf-lib';
import { coverPaints, maskPaints } from '@/diff/model';
import { cloudPath } from '@/diff/revisions';
import { brandingLayout, stampLayout, tokenContext } from '@/engine/branding';
import { eraseInContent, emptyReport, type EraseReport } from '@/engine/content/eraser';
import { erasePage, readPageContent } from '@/engine/content/pageContent';
import { isNativeEdit, nativeEraseSucceeded, redactTargets, redactionNeedsRaster, textEraseTargets } from '@/engine/eraseTargets';
import { ensureHbFont, getFamily, hbFontFor, isPdfFamily, nearestWeight, parsePdfFamilyId, resolveVariant, variantKey } from '@/engine/fonts';
import {
  applyMatrix,
  cropBoxInUserSpace,
  denormalizeRect,
  displayToUserMatrix,
  finalSize,
  hasCrop,
  normalizeRotation,
  type Matrix,
} from '@/engine/geometry';
import { inkPaths } from '@/engine/ink';
import { attachAnnotationPages, detachAnnotationPages, fillForm, rebuildAcroForm, valuesForSource } from '@/engine/forms';
import { addLinkAnnotation, attachInternalLinks, detachInternalLinks, writeOutline, type OutlineNode } from '@/engine/links';
import { getPdfBytes } from '@/engine/pdfjs';
import { runStyles } from '@/engine/richText';
import { renderPage } from '@/engine/render';
import { extractPageText } from '@/engine/text';
import { canvasMeasurer, layoutText } from '@/engine/textLayout';
import { hexToUnit } from '@/lib/color';
import { dataUrlToBytes } from '@/lib/download';
import type { Bookmark, DocumentModel, ExportSettings, MeasureElement, NoteElement, PageElement, PageModel, PageScale, Point, Rotation, SourceDoc, TextStyle } from '@/state/types';
import { DEFAULT_SCALE, MEASURE_LINE, MEASURE_TEXT, centroid, labelPlacement, measureLabel, measurePoints } from '@/engine/measure';
import { recompressImages, type CompressionStats } from './compress';
import { PdfTextWriter, type FontSpec } from './fontWriter';
import { ocrCanvas, ocrSourcePage, type OcrWord } from './ocr';
import { applyPdfA } from './pdfa';
import { protectPdf, type ProtectOptions } from './encrypt';

export const PRODUCER = 'Milooze PDF (pdf-lib, HarfBuzz)';
export const CREATOR = 'Milooze PDF';

export interface ComposeProgress {
  phase: string;
  ratio: number;
}

export interface ComposeOptions {
  settings: ExportSettings;
  fileName: string;
  onProgress?: (p: ComposeProgress) => void;
  signal?: AbortSignal;
  /** Rendu rapide pour le diff : ni compression, ni PDF/A, ni OCR. */
  preview?: boolean;
  /** Protection par mot de passe et droits (incompatible avec PDF/A). */
  protect?: ProtectOptions;
}

export interface ComposeResult {
  bytes: Uint8Array;
  warnings: string[];
  compression: CompressionStats | null;
  ocrPages: number;
  rasterizedPages: number;
  redactedPages: number;
  /** Blocs dont le texte d'origine a été effacé dans le flux de contenu. */
  nativeEdits: number;
}

const RASTER_DPI = 200;

class Aborted extends Error {
  constructor() {
    super('Export annulé');
    this.name = 'AbortError';
  }
}

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw new Aborted();
}

const pdfColor = (hex: string) => {
  const [r, g, b] = hexToUnit(hex);
  return rgb(r, g, b);
};

/* ------------------------------------------------------------------ */
/* Polices                                                             */
/* ------------------------------------------------------------------ */

type FontStyle = Pick<TextStyle, 'fontFamily' | 'fontWeight' | 'italic'>;

const WEIGHT_NAMES: Record<number, string> = { 400: 'Regular', 500: 'Medium', 600: 'SemiBold', 700: 'Bold' };

/** Description d'une variante de police pour l'écrivain (police HarfBuzz chargée). */
export function fontSpecFor(style: FontStyle): FontSpec {
  if (isPdfFamily(style.fontFamily) && !hbFontFor(style)) {
    // Police incorporée indisponible (source fermée, police refusée) : famille de repli.
    const fallback = parsePdfFamilyId(style.fontFamily)?.fallback ?? 'inter';
    return fontSpecFor({ fontFamily: fallback, fontWeight: nearestWeight(fallback, style.fontWeight), italic: style.italic });
  }
  const fam = getFamily(style.fontFamily);
  const variant = resolveVariant(style.fontFamily, style.fontWeight, style.italic);
  const hb = hbFontFor(style);
  if (!hb) throw new Error(`Police non chargée : ${fam.label}`);
  const weight = WEIGHT_NAMES[variant.weight] ?? 'Regular';
  return {
    key: variantKey(style.fontFamily, style.fontWeight, style.italic),
    hb,
    psName: `${fam.psName}-${variant.italic ? (weight === 'Regular' ? 'Italic' : `${weight}Italic`) : weight}`,
    serif: fam.category === 'serif',
    mono: fam.category === 'mono',
    italic: variant.italic,
  };
}

/* ------------------------------------------------------------------ */
/* Dessin                                                              */
/* ------------------------------------------------------------------ */

interface DrawCtx {
  doc: PDFDocument;
  page: PDFPage;
  /** Hauteur de l'espace affiché courant (pour inverser l'axe y). */
  H: number;
  writer: PdfTextWriter;
  /** Blocs dont le texte d'origine a été effacé nativement (pas d'aplat). */
  nativeErased: Set<string>;
  /** Échelle de mesure de la page. */
  pageScale?: PageScale;
}

function withMatrix(page: PDFPage, m: Matrix, draw: () => void) {
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...m));
  draw();
  page.pushOperators(popGraphicsState());
}

/** Écrit une ligne : `baselineDown` en espace affiché (y vers le bas). */
function drawLine(
  ctx: DrawCtx,
  text: string,
  x: number,
  baselineDown: number,
  style: TextStyle,
  opacity = 1,
  angleCss = 0,
  center?: { cx: number; cy: number; w: number; asc: number; desc: number },
) {
  let ox = x;
  let oy = ctx.H - baselineDown;
  if (angleCss && center) {
    const theta = (-angleCss * Math.PI) / 180;
    const vx = center.w / 2;
    const vy = (center.asc - center.desc) / 2;
    const cxUp = center.cx;
    const cyUp = ctx.H - center.cy;
    ox = cxUp - (vx * Math.cos(theta) - vy * Math.sin(theta));
    oy = cyUp - (vx * Math.sin(theta) + vy * Math.cos(theta));
  }
  ctx.writer.show(ctx.page, fontSpecFor(style), text, {
    x: ox,
    y: oy,
    size: style.fontSize,
    letterSpacing: style.letterSpacing,
    color: hexToUnit(style.color),
    opacity,
    rotate: -angleCss,
  });
}

function roundedRectPath(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  return `M${x + rr} ${y}H${x + w - rr}Q${x + w} ${y} ${x + w} ${y + rr}V${y + h - rr}Q${x + w} ${y + h} ${x + w - rr} ${y + h}H${x + rr}Q${x} ${y + h} ${x} ${y + h - rr}V${y + rr}Q${x} ${y} ${x + rr} ${y}Z`;
}

/** Style des étiquettes de mesure (même rendu qu'à l'écran). */
const MEASURE_STYLE: TextStyle = { fontFamily: 'inter', fontWeight: 600, italic: false, fontSize: MEASURE_TEXT, lineHeight: 1, letterSpacing: 0, color: '#000000', align: 'left' };

/** Recense les textes d'un élément (polices) et prépare ses images. */
function collectElement(
  doc: PDFDocument,
  el: PageElement,
  styles: Map<string, FontStyle>,
  texts: [FontStyle, string, number][],
  images: Map<string, Promise<PDFImage>>,
  pageScale?: PageScale,
): void {
  const need = (style: TextStyle, text: string) => {
    styles.set(variantKey(style.fontFamily, style.fontWeight, style.italic), style);
    texts.push([style, text, style.letterSpacing]);
  };
  if (el.type === 'text') {
    if (el.text.trim()) {
      for (const line of layoutText(el.text, el.style, el.rect.w, canvasMeasurer, el.runs).lines) {
        // Texte riche : chaque morceau dans sa police (graisse, italique, famille).
        if (line.spans) for (const sp of line.spans) if (sp.text.trim()) need(sp.style, sp.text);
        if (!line.spans && line.text) need(el.style, line.text);
      }
    }
  } else if (el.type === 'stamp') {
    const layout = stampLayout(el);
    need(layout.label.style, layout.label.text);
    if (layout.meta) need(layout.meta.style, layout.meta.text);
  } else if (el.type === 'measure') {
    need(MEASURE_STYLE, measureLabel(el, pageScale ?? DEFAULT_SCALE));
  } else if (el.type === 'image' && !images.has(el.dataUrl)) {
    const bytes = dataUrlToBytes(el.dataUrl);
    images.set(el.dataUrl, el.mime === 'image/png' ? doc.embedPng(bytes) : doc.embedJpg(bytes));
  }
}

function drawElement(ctx: DrawCtx, el: PageElement, images: Map<string, PDFImage>): void {
  const { page, H } = ctx;
  const r = el.rect;
  switch (el.type) {
    case 'text': {
      // Aplat de repli seulement si l'effacement natif n'a pas pu s'appliquer.
      if (el.mask?.enabled && !ctx.nativeErased.has(el.id)) {
        const m = el.mask.rect;
        page.drawRectangle({ x: m.x, y: H - m.y - m.h, width: m.w, height: m.h, color: pdfColor(el.mask.color) });
      }
      if (!el.text.trim()) return;
      const layout = layoutText(el.text, el.style, r.w, canvasMeasurer, el.runs);
      for (const line of layout.lines) {
        if (!line.text) continue;
        if (line.spans) {
          // Même découpage, mêmes abscisses et même ligne de base qu'à l'écran.
          for (const sp of line.spans) if (sp.text.trim()) drawLine(ctx, sp.text, r.x + line.x + sp.x, r.y + line.baseline - (sp.rise ?? 0), sp.style);
        } else drawLine(ctx, line.text, r.x + line.x, r.y + line.baseline, el.style);
      }
      return;
    }
    case 'markup': {
      for (const part of el.parts) {
        const p = denormalizeRect(part, r);
        if (el.kind === 'highlight') {
          page.drawRectangle({ x: p.x, y: H - p.y - p.h, width: p.w, height: p.h, color: pdfColor(el.color), opacity: el.opacity, blendMode: BlendMode.Multiply });
        } else {
          const t = Math.max(0.8, p.h * 0.07);
          const top = el.kind === 'underline' ? p.y + p.h - t * 1.2 : p.y + p.h * 0.52 - t / 2;
          page.drawRectangle({ x: p.x, y: H - top - t, width: p.w, height: t, color: pdfColor(el.color), opacity: el.opacity });
        }
      }
      return;
    }
    case 'note': {
      // Version aplatie (PDF/A ou export sans annotations natives) : pastille colorée.
      const c = hexToUnit(el.color);
      page.drawSvgPath(roundedRectPath(0, 0, r.w, r.h, r.w * 0.22), { x: r.x, y: H - r.y, color: rgb(c[0], c[1], c[2]), opacity: el.resolved ? 0.45 : 1 });
      for (let i = 0; i < 3; i++) {
        const y = r.y + r.h * (0.32 + i * 0.16);
        page.drawLine({
          start: { x: r.x + r.w * 0.25, y: H - y },
          end: { x: r.x + r.w * (i === 2 ? 0.55 : 0.75), y: H - y },
          thickness: Math.max(0.8, r.h * 0.07),
          color: rgb(1, 1, 1),
          lineCap: LineCapStyle.Round,
        });
      }
      return;
    }
    case 'stamp': {
      const layout = stampLayout(el);
      const inset = layout.border / 2;
      page.drawSvgPath(roundedRectPath(inset, inset, r.w - layout.border, r.h - layout.border, layout.radius - inset), {
        x: r.x,
        y: H - r.y,
        color: pdfColor(el.color),
        opacity: 0.07,
        borderColor: pdfColor(el.color),
        borderWidth: layout.border,
        borderOpacity: 1,
      });
      drawLine(ctx, layout.label.text, r.x + layout.label.x, r.y + layout.label.baseline, layout.label.style);
      if (layout.meta) drawLine(ctx, layout.meta.text, r.x + layout.meta.x, r.y + layout.meta.baseline, layout.meta.style);
      return;
    }
    case 'ink': {
      // Même géométrie qu'à l'écran : contour (souris, doigt) ou remplissage
      // à largeur variable (pression du stylet).
      const { stroke, fill } = inkPaths(el.strokes, r.w, r.h, el.width);
      if (stroke) {
        page.pushOperators(pushGraphicsState(), setLineJoin(LineJoinStyle.Round));
        page.drawSvgPath(stroke, { x: r.x, y: H - r.y, borderColor: pdfColor(el.color), borderWidth: el.width, borderOpacity: el.opacity, borderLineCap: LineCapStyle.Round });
        page.pushOperators(popGraphicsState());
      }
      if (fill) page.drawSvgPath(fill, { x: r.x, y: H - r.y, color: pdfColor(el.color), opacity: el.opacity, borderWidth: 0 });
      return;
    }
    case 'measure': {
      drawMeasure(ctx, el);
      return;
    }
    case 'image': {
      const img = images.get(el.dataUrl);
      if (!img) return;
      page.drawImage(img, { x: r.x, y: H - r.y - r.h, width: r.w, height: r.h, opacity: el.opacity });
      return;
    }
    case 'shape': {
      if (el.cloud && el.stroke) {
        page.drawSvgPath(cloudPath(r), {
          x: 0,
          y: H,
          borderColor: pdfColor(el.stroke),
          borderWidth: el.strokeWidth,
          color: el.fillOpacity > 0 ? pdfColor(el.fill) : undefined,
          opacity: el.fillOpacity > 0 ? el.fillOpacity : undefined,
          borderLineCap: LineCapStyle.Round,
        });
        return;
      }
      if (el.fillOpacity > 0) page.drawRectangle({ x: r.x, y: H - r.y - r.h, width: r.w, height: r.h, color: pdfColor(el.fill), opacity: el.fillOpacity });
      if (el.stroke && el.strokeWidth > 0) {
        const s = el.strokeWidth;
        page.drawRectangle({ x: r.x + s / 2, y: H - r.y - r.h + s / 2, width: r.w - s, height: r.h - s, borderColor: pdfColor(el.stroke), borderWidth: s });
      }
      return;
    }
  }
}

/** Mesure : segment coté ou surface, étiquette sur fond blanc (comme à l'écran). */
function drawMeasure(ctx: DrawCtx, el: MeasureElement): void {
  const { page, H } = ctx;
  const color = pdfColor(el.color);
  const pts = measurePoints(el);
  const label = measureLabel(el, ctx.pageScale ?? DEFAULT_SCALE);
  const style = { ...MEASURE_STYLE, color: el.color };
  let at: { x: number; y: number; angle: number };
  if (el.kind === 'distance') {
    const [a, b] = pts;
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const tick = 3.2;
    const nx = (-(b.y - a.y) / len) * tick;
    const ny = ((b.x - a.x) / len) * tick;
    const seg = (p: Point, q: Point) => page.drawLine({ start: { x: p.x, y: H - p.y }, end: { x: q.x, y: H - q.y }, thickness: MEASURE_LINE, color, lineCap: LineCapStyle.Round });
    seg(a, b);
    seg({ x: a.x - nx, y: a.y - ny }, { x: a.x + nx, y: a.y + ny });
    seg({ x: b.x - nx, y: b.y - ny }, { x: b.x + nx, y: b.y + ny });
    at = labelPlacement(a, b, MEASURE_TEXT * 0.45);
  } else {
    const d = `M${pts.map((p) => `${p.x} ${p.y}`).join(' L')} Z`;
    page.drawSvgPath(d, { x: 0, y: H, color, opacity: 0.12, borderColor: color, borderWidth: MEASURE_LINE });
    at = { ...centroid(pts), angle: 0 };
  }
  // Fond blanc sous l'étiquette, tourné comme elle.
  const spec = fontSpecFor(style);
  const w = ctx.writer.widthOf(spec, label, style.fontSize) + 2;
  const h = style.fontSize * 1.15;
  const th = (-at.angle * Math.PI) / 180;
  const cx = at.x;
  const cy = H - at.y;
  page.drawRectangle({
    x: cx + (-w / 2) * Math.cos(th) - (-h / 2) * Math.sin(th),
    y: cy + (-w / 2) * Math.sin(th) + (-h / 2) * Math.cos(th),
    width: w,
    height: h,
    rotate: degrees(-at.angle),
    color: rgb(1, 1, 1),
    opacity: 0.85,
  });
  const { ascent, descent } = canvasMeasurer.metrics(style);
  drawLine(ctx, label, at.x - w / 2, at.y, style, 1, at.angle, { cx: at.x, cy: at.y, w: w - 2, asc: ascent, desc: descent });
}

function includeElement(el: PageElement, s: ExportSettings, nativeNotes: boolean): boolean {
  switch (el.type) {
    case 'measure':
      return s.includeMarkup;
    case 'note':
      return s.includeComments && !nativeNotes;
    case 'markup':
      return s.includeMarkup;
    case 'ink':
      return el.signature || s.includeMarkup;
    case 'stamp':
      return s.includeStamps;
    case 'link':
      // Annotation /Link ajoutée après la composition, pas un dessin.
      return false;
    default:
      return true;
  }
}

/** Rectangle d'un élément (espace d'affichage d'origine) en espace utilisateur PDF. */
function userRect(m: Matrix, H: number, r: { x: number; y: number; w: number; h: number }): [number, number, number, number] {
  const a = applyMatrix(m, { x: r.x, y: H - r.y - r.h });
  const b = applyMatrix(m, { x: r.x + r.w, y: H - r.y });
  return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)];
}

/** Note de révision exportée comme annotation PDF native (avec apparence). */
function addNoteAnnotation(doc: PDFDocument, page: PDFPage, note: NoteElement, m: Matrix, H: number) {
  const r = note.rect;
  const a = applyMatrix(m, { x: r.x, y: H - r.y - r.h });
  const b = applyMatrix(m, { x: r.x + r.w, y: H - r.y });
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const w = Math.abs(b.x - a.x);
  const h = Math.abs(b.y - a.y);
  const [cr, cg, cb] = hexToUnit(note.color);
  const ops = [
    pushGraphicsState(),
    setFillingRgbColor(cr, cg, cb),
    moveTo(w * 0.2, 0),
    lineTo(w * 0.8, 0),
    lineTo(w, h * 0.2),
    lineTo(w, h * 0.8),
    lineTo(w * 0.8, h),
    lineTo(w * 0.2, h),
    lineTo(0, h * 0.8),
    lineTo(0, h * 0.2),
    closePath(),
    fill(),
    setStrokingRgbColor(1, 1, 1),
    setLineWidth(Math.max(0.8, h * 0.07)),
    setLineCap(LineCapStyle.Round),
    moveTo(w * 0.25, h * 0.68),
    lineTo(w * 0.75, h * 0.68),
    moveTo(w * 0.25, h * 0.52),
    lineTo(w * 0.75, h * 0.52),
    moveTo(w * 0.25, h * 0.36),
    lineTo(w * 0.55, h * 0.36),
    stroke(),
    popGraphicsState(),
  ];
  const ap = doc.context.formXObject(ops, { BBox: [0, 0, w, h], Resources: {} });
  const date = new Date(note.createdAt);
  const annot = doc.context.obj({
    Type: 'Annot',
    Subtype: 'Text',
    Rect: [x0, y0, x0 + w, y0 + h],
    Contents: PDFHexString.fromText(`${note.resolved ? '[Résolue] ' : ''}${note.text}`),
    T: PDFHexString.fromText(note.author),
    M: PDFString.fromDate(date),
    NM: PDFString.of(note.id),
    Name: 'Comment',
    C: [cr, cg, cb],
    F: 4 | 8 | 16,
    Open: false,
    AP: { N: doc.context.register(ap) },
  });
  page.node.addAnnot(doc.context.register(annot));
}

/* ------------------------------------------------------------------ */
/* Composition                                                         */
/* ------------------------------------------------------------------ */

interface PageGeo {
  base: Rotation;
  view: [number, number, number, number];
}

/**
 * Rendu matriciel d'une page source. Avec `redact`, les masques sont peints
 * dans l'image : le contenu caché n'existe plus dans le fichier exporté.
 */
async function renderRaster(page: PageModel, redact: boolean): Promise<HTMLCanvasElement> {
  const canvas = await renderPage(page.source!.sourceId, page.source!.index, RASTER_DPI / 72).promise;
  if (!canvas) throw new Error('Rendu de la page impossible');
  if (redact) {
    const ctx = canvas.getContext('2d')!;
    const s = canvas.width / page.width;
    for (const m of maskPaints(page)) {
      ctx.fillStyle = m.color;
      ctx.fillRect(Math.floor(m.rect.x * s), Math.floor(m.rect.y * s), Math.ceil(m.rect.w * s) + 1, Math.ceil(m.rect.h * s) + 1);
    }
  }
  return canvas;
}

async function canvasToJpeg(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.9));
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) throw new Error('Encodage JPEG impossible');
  return new Uint8Array(await blob.arrayBuffer());
}

async function rasterPage(doc: PDFDocument, page: PageModel, jpeg: Uint8Array): Promise<PDFPage> {
  const out = doc.addPage([page.width, page.height]);
  const img = await doc.embedJpg(jpeg);
  out.drawImage(img, { x: 0, y: 0, width: page.width, height: page.height });
  return out;
}

/** Analyse (sans modification) des effacements nécessaires au caviardage d'une page source. */
function analyzeRedaction(srcDoc: PDFDocument, pm: PageModel, info: SourceDoc['pages'][number]): EraseReport {
  const targets = redactTargets(pm, info);
  if (!targets.length) return emptyReport();
  const page = srcDoc.getPage(pm.source!.index);
  return eraseInContent(readPageContent(page), {
    ctx: srcDoc.context,
    resources: page.node.Resources(),
    targets,
    registerForm: () => 'MzAnalyse',
  });
}

export async function composePdf(model: DocumentModel, sources: Record<string, SourceDoc>, opts: ComposeOptions): Promise<ComposeResult> {
  const { settings, signal } = opts;
  const report = (phase: string, ratio: number) => opts.onProgress?.({ phase, ratio: Math.min(1, Math.max(0, ratio)) });
  const warnings: string[] = [];
  const archive = settings.quality === 'archive' && !opts.preview;
  const wantOcr = settings.format === 'pdf-ocr' && !opts.preview;
  const nativeNotes = !archive;
  const total = model.pages.length;
  const tokenDoc = { title: model.title, metadata: model.metadata };
  const now = Date.now();

  report('Préparation du document', 0.02);
  const out = await PDFDocument.create();
  const writer = new PdfTextWriter(out);
  const imagePromises = new Map<string, Promise<PDFImage>>();

  // 1. Sources lisibles par pdf-lib.
  const loaded = new Map<string, PDFDocument>();
  const usedSources = new Set(model.pages.map((p) => p.source?.sourceId).filter(Boolean) as string[]);
  for (const id of usedSources) {
    const src = sources[id];
    if (!src?.editable) continue;
    try {
      loaded.set(id, await PDFDocument.load(getPdfBytes(id), { updateMetadata: false }));
    } catch {
      warnings.push(`« ${src.name} » a été recomposé en images (structure non modifiable).`);
    }
  }
  checkAbort(signal);

  // Formulaires : valeurs saisies écrites dans chaque source avant la copie de
  // ses pages (apparences régénérées pour les seuls champs modifiés). Figés
  // sur demande, et toujours en archivage (PDF/A : pas de champ à régénérer).
  const flattenForms = !!settings.flattenForms || archive;
  for (const [id, srcDoc] of loaded) {
    const values = valuesForSource(model.formValues, id);
    if (!values.size && !(flattenForms && sources[id]?.info.hasForms)) continue;
    const fill = fillForm(srcDoc, values, { flatten: flattenForms });
    if (fill.problems.length) warnings.push(`Formulaire : ${fill.problems.slice(0, 3).join(' ; ')}${fill.problems.length > 3 ? '…' : ''}`);
  }
  // Annotations détachées de leur page avant copie (sinon chaque page serait dupliquée),
  // liens internes réduits à des marques (page cible rattachée après la composition).
  for (const [id, srcDoc] of loaded) {
    detachAnnotationPages(srcDoc);
    detachInternalLinks(srcDoc, id);
  }

  // 2. Caviardage : les glyphes sous les masques sont effacés du flux ; si une
  //    zone recouvre une image ou un tracé, la page est recomposée en image.
  //    Puis OCR (avant composition : les mots alimentent le sous-ensemble de police).
  const redacted = new Map<number, Uint8Array>();
  const vectorRedaction = new Set<number>();
  const ocrWords = new Map<number, OcrWord[]>();
  for (const [i, pm] of model.pages.entries()) {
    if (!pm.source) continue;
    checkAbort(signal);
    const src = sources[pm.source.sourceId];
    const srcDoc = loaded.get(pm.source.sourceId);
    let raster = false;
    if (!opts.preview && settings.secureMasks && coverPaints(pm).length) {
      if (srcDoc && src) {
        const analysis = analyzeRedaction(srcDoc, pm, src.pages[pm.source.index]);
        raster = redactionNeedsRaster(redactTargets(pm, src.pages[pm.source.index]), analysis);
        if (!raster) vectorRedaction.add(i);
      } else raster = true;
    }
    let needsOcr = false;
    if (wantOcr) {
      const text = await extractPageText(pm.source.sourceId, pm.source.index).catch(() => null);
      needsOcr = settings.ocrAllPages || raster || !text || text.charCount < 20 || !src?.editable || !srcDoc;
    }
    if (!raster && !needsOcr) continue;
    const base = 0.04 + 0.32 * (i / total);
    report(raster ? `Caviardage, page ${i + 1} / ${total}` : `Reconnaissance du texte, page ${i + 1} / ${total}`, base);
    const onStatus = (status: string, p: number) =>
      report(/load|initiali/i.test(status) ? 'Chargement du moteur OCR…' : `Reconnaissance du texte, page ${i + 1} / ${total}`, base + (0.32 / total) * p);
    if (raster) {
      const canvas = await renderRaster(pm, true);
      if (needsOcr) {
        const words = await ocrCanvas(canvas, pm.width, settings.ocrLanguage, onStatus);
        if (words.length) ocrWords.set(i, words);
      }
      redacted.set(i, await canvasToJpeg(canvas));
    } else {
      const words = await ocrSourcePage(pm.source.sourceId, pm.source.index, settings.ocrLanguage, onStatus);
      if (words.length) ocrWords.set(i, words);
    }
  }
  const ocrStyle: TextStyle = { fontFamily: 'inter', fontWeight: 400, italic: false, fontSize: 10, lineHeight: 1, letterSpacing: 0, color: '#000000', align: 'left' };

  // 3. Polices (HarfBuzz) et images.
  report('Mise en forme du texte', 0.38);
  const pageDrawables = model.pages.map((pm) => pm.elements.filter((el) => includeElement(el, settings, nativeNotes)));
  const styles = new Map<string, FontStyle>();
  const texts: [FontStyle, string, number][] = [];
  const brandingStyles = model.pages.map(() => null as ReturnType<typeof brandingLayout> | null);
  // Toutes les polices doivent être chargées avant la composition des lignes.
  const preload = new Map<string, FontStyle>();
  const need = (st: FontStyle) => {
    preload.set(variantKey(st.fontFamily, st.fontWeight, st.italic), st);
    // Police incorporée : sa famille de repli aussi (caractères absents, police indisponible).
    const fallback = parsePdfFamilyId(st.fontFamily)?.fallback;
    if (fallback) preload.set(variantKey(fallback, st.fontWeight, st.italic), { fontFamily: fallback, fontWeight: nearestWeight(fallback, st.fontWeight), italic: st.italic });
  };
  for (const pm of model.pages) {
    for (const el of pm.elements) {
      if (el.type === 'text') for (const st of runStyles(el.style, el.runs)) need(st);
      if (el.type === 'measure') need(MEASURE_STYLE);
    }
  }
  preload.set(variantKey('inter', 700, false), { fontFamily: 'inter', fontWeight: 700, italic: false });
  preload.set(variantKey('inter', 500, false), { fontFamily: 'inter', fontWeight: 500, italic: false });
  preload.set(variantKey('inter', 400, false), ocrStyle);
  preload.set(variantKey(model.branding.fontFamily, 400, false), { fontFamily: model.branding.fontFamily, fontWeight: 400, italic: false });
  preload.set(variantKey(model.branding.fontFamily, 700, false), { fontFamily: model.branding.fontFamily, fontWeight: 700, italic: false });
  await Promise.all(
    [...preload.values()].map((st) =>
      ensureHbFont(st.fontFamily, st.fontWeight, st.italic).catch((err) => {
        // Une police incorporée inexploitable n'empêche pas l'export : repli.
        if (!isPdfFamily(st.fontFamily)) throw err;
      }),
    ),
  );
  model.pages.forEach((pm, i) => {
    for (const el of pageDrawables[i]) collectElement(out, el, styles, texts, imagePromises, pm.scale);
    if (settings.applyBranding || settings.applyWatermark) {
      const f = finalSize(pm);
      const layout = brandingLayout(model.branding, tokenContext(i, total, tokenDoc, opts.fileName, now), f.w, f.h, {
        bands: settings.applyBranding,
        watermark: settings.applyWatermark,
      });
      brandingStyles[i] = layout;
      for (const t of layout.texts) texts.push([t.style, t.text, t.style.letterSpacing]);
    }
    for (const w of ocrWords.get(i) ?? []) texts.push([ocrStyle, w.text, 0]);
  });
  for (const [style, text, ls] of texts) writer.prepare(fontSpecFor(style), text, ls);
  report('Incorporation des polices', 0.42);
  const { fallbacks } = await writer.embedAll();
  if (fallbacks.length) warnings.push(`Sous-ensemble indisponible pour ${[...new Set(fallbacks)].join(', ')} : police complète incorporée.`);
  const images = new Map<string, PDFImage>();
  for (const [k, p] of imagePromises) images.set(k, await p);
  checkAbort(signal);

  // 4. Copie des pages sources (une copie par occurrence, pour autoriser les doublons).
  const copies = new Map<string, PDFPage[]>();
  for (const [id, srcDoc] of loaded) {
    const indices = model.pages.filter((p) => p.source?.sourceId === id).map((p) => p.source!.index);
    const unique = [...new Set(indices)];
    const firstCopies = await out.copyPages(srcDoc, unique);
    const pool = new Map<number, PDFPage[]>();
    unique.forEach((idx, k) => pool.set(idx, [firstCopies[k]]));
    for (const idx of unique) {
      const count = indices.filter((i) => i === idx).length;
      while (pool.get(idx)!.length < count) pool.get(idx)!.push((await out.copyPages(srcDoc, [idx]))[0]);
    }
    for (const [idx, list] of pool) copies.set(`${id}:${idx}`, list);
  }

  // 5. Composition.
  const outPages: PDFPage[] = [];
  /** Par page du modèle : matrice affichage → utilisateur et rotation d'origine (liens, signets). */
  const pageGeo: { m: Matrix; base: number }[] = [];
  let rasterized = 0;
  let nativeEdits = 0;
  let coverFallbacks = 0;
  for (const [i, pm] of model.pages.entries()) {
    checkAbort(signal);
    report(`Composition de la page ${i + 1} / ${total}`, 0.47 + 0.25 * (i / total));
    let pdfPage: PDFPage;
    let geo: PageGeo;
    const nativeErased = new Set<string>();
    const src = pm.source ? sources[pm.source.sourceId] : null;
    const pool = pm.source ? copies.get(`${pm.source.sourceId}:${pm.source.index}`) : undefined;
    const redactedJpeg = redacted.get(i);
    if (pm.source && redactedJpeg) {
      pdfPage = await rasterPage(out, pm, redactedJpeg);
      geo = { base: 0, view: [0, 0, pm.width, pm.height] };
    } else if (pm.source && pool?.length) {
      pdfPage = pool.shift()!;
      out.addPage(pdfPage);
      const info = src!.pages[pm.source.index];
      geo = { base: info.rotate, view: info.view };
      // Édition native : glyphes d'origine retirés du flux de contenu.
      // Texte extrait seulement si la page a des blocs natifs : sur un plan CAO,
      // l'extraction relit un flux de plusieurs dizaines de Mo.
      const hasNative = pm.elements.some((e) => e.type === 'text' && isNativeEdit(e));
      const pageText = hasNative ? await extractPageText(pm.source.sourceId, pm.source.index).catch(() => null) : null;
      const targets = [...textEraseTargets(pm, pageText, info), ...(vectorRedaction.has(i) ? redactTargets(pm, info) : [])];
      if (targets.length) {
        const result = erasePage(pdfPage, targets);
        for (const el of pm.elements) {
          if (el.type !== 'text' || !el.origin || !el.mask?.enabled) continue;
          if (nativeEraseSucceeded(el, result)) {
            nativeErased.add(el.id);
            nativeEdits++;
          } else coverFallbacks++;
        }
      }
    } else if (pm.source) {
      pdfPage = await rasterPage(out, pm, await canvasToJpeg(await renderRaster(pm, false)));
      rasterized++;
      geo = { base: 0, view: [0, 0, pm.width, pm.height] };
    } else {
      pdfPage = out.addPage([pm.width, pm.height]);
      geo = { base: 0, view: [0, 0, pm.width, pm.height] };
    }
    outPages.push(pdfPage);
    // Isole le contenu d'origine (q … Q) : une matrice laissée modifiée par la
    // source ne doit pas déformer ce que l'on ajoute.
    pdfPage.node.normalize();
    pdfPage.node.wrapContentStreams(out.context.getPushGraphicsStateContentStream(), out.context.getPopGraphicsStateContentStream());

    const ctx: DrawCtx = { doc: out, page: pdfPage, H: pm.height, writer, nativeErased, pageScale: pm.scale };
    const m = displayToUserMatrix(geo.base, geo.view);
    pageGeo.push({ m, base: geo.base });

    // Couche OCR invisible.
    const words = ocrWords.get(i);
    if (words?.length) {
      const spec = fontSpecFor(ocrStyle);
      withMatrix(pdfPage, m, () => {
        for (const w of words) {
          const size = Math.max(2, w.h * 0.92);
          const natural = writer.widthOf(spec, w.text, size);
          const scaleX = natural > 0 ? Math.max(10, Math.min(400, (w.w / natural) * 100)) : 100;
          writer.show(pdfPage, spec, w.text, { x: w.x, y: pm.height - w.baseline, size, invisible: true, horizontalScale: scaleX });
        }
      });
    }

    // Éléments, dans l'ordre de la pile.
    withMatrix(pdfPage, m, () => {
      for (const el of pageDrawables[i]) drawElement(ctx, el, images);
    });

    if (settings.includeComments && nativeNotes) {
      for (const el of pm.elements) if (el.type === 'note') addNoteAnnotation(out, pdfPage, el, m, pm.height);
    }

    // Rotation et recadrage.
    const totalRotation = normalizeRotation(geo.base + pm.rotation);
    pdfPage.setRotation(degrees(totalRotation));
    let finalBox = geo.view;
    if (hasCrop(pm.crop)) {
      finalBox = cropBoxInUserSpace(pm, geo.base, geo.view);
      pdfPage.setCropBox(finalBox[0], finalBox[1], finalBox[2] - finalBox[0], finalBox[3] - finalBox[1]);
      pdfPage.setTrimBox(finalBox[0], finalBox[1], finalBox[2] - finalBox[0], finalBox[3] - finalBox[1]);
    }

    // Image de marque, dans l'espace final (après rotation et recadrage).
    const layout = brandingStyles[i];
    if (layout && (layout.texts.length || layout.lines.length)) {
      const f = finalSize(pm);
      const fm = displayToUserMatrix(totalRotation, finalBox);
      const bctx: DrawCtx = { ...ctx, H: f.h };
      withMatrix(pdfPage, fm, () => {
        for (const l of layout.lines) {
          pdfPage.drawLine({ start: { x: l.x1, y: f.h - l.y1 }, end: { x: l.x2, y: f.h - l.y2 }, thickness: l.width, color: pdfColor(l.color) });
        }
        for (const t of layout.texts) {
          const { ascent, descent } = canvasMeasurer.metrics(t.style);
          drawLine(bctx, t.text, t.x, t.baseline, t.style, t.opacity, t.angle, { cx: t.cx, cy: t.cy, w: t.width, asc: ascent, desc: descent });
        }
      });
    }
  }
  // Annotations rattachées à leurs pages ; champs de formulaire à nouveau remplissables.
  attachAnnotationPages(out, outPages);
  if (!flattenForms) rebuildAcroForm(out, outPages, [...loaded.values()]);

  // Liens du PDF d'origine : vers la page exportée qui copie leur cible (sinon retirés).
  const pageIndexById = new Map(model.pages.map((p, i) => [p.id, i]));
  const links = attachInternalLinks(out, outPages, (sourceId, index) => {
    const i = model.pages.findIndex((p) => p.source?.sourceId === sourceId && p.source.index === index);
    return i >= 0 ? outPages[i].ref : null;
  });
  if (links.dropped) warnings.push(`${links.dropped} lien(s) interne(s) retiré(s) : leur page cible n’est pas exportée.`);
  // Liens ajoutés.
  model.pages.forEach((pm, i) => {
    for (const el of pm.elements) {
      if (el.type !== 'link') continue;
      const rect = userRect(pageGeo[i].m, pm.height, el.rect);
      if (el.target.kind === 'url') {
        if (el.target.url) addLinkAnnotation(out, outPages[i], rect, { url: el.target.url });
      } else {
        const t = pageIndexById.get(el.target.pageId);
        if (t !== undefined) addLinkAnnotation(out, outPages[t], rect, { page: outPages[t].ref });
      }
    }
  });
  // Signets : plan du document (pages non exportées ignorées, leurs sous-signets remontent).
  const outline = (items: Bookmark[]): OutlineNode[] =>
    items.flatMap((b) => {
      const i = pageIndexById.get(b.pageId);
      const children = outline(b.children ?? []);
      if (i === undefined) return children;
      const g = pageGeo[i];
      const top = b.top !== undefined && g.base === 0 ? applyMatrix(g.m, { x: 0, y: model.pages[i].height - b.top }).y : undefined;
      return [{ title: b.title, page: outPages[i].ref, top, children }];
    });
  writeOutline(out, outline(model.bookmarks ?? []));

  if (writer.missing.size) {
    warnings.push(`Caractères absents des polices, remplacés par « ? » : ${[...writer.missing].slice(0, 6).join(', ')}${writer.missing.size > 6 ? '…' : ''}`);
  }
  if (coverFallbacks) warnings.push(`${coverFallbacks} bloc(s) masqué(s) par un aplat : leur texte d’origine n’a pas pu être effacé du flux (police ou encodage non analysable).`);
  if (rasterized) warnings.push(`${rasterized} page(s) recomposée(s) en images ${RASTER_DPI} ppp (source chiffrée ou non standard).`);
  if (redacted.size && !wantOcr) warnings.push(`${redacted.size} page(s) caviardée(s) recomposée(s) en image (masque sur une image ou un tracé) : exportez en « PDF interrogeable » pour conserver leur texte.`);

  // 6. Métadonnées.
  const date = new Date(now);
  out.setTitle(model.title);
  if (model.metadata.author) out.setAuthor(model.metadata.author);
  if (model.metadata.subject) out.setSubject(model.metadata.subject);
  if (model.metadata.keywords.trim()) out.setKeywords([model.metadata.keywords.trim()]);
  out.setCreator(CREATOR);
  out.setProducer(PRODUCER);
  out.setCreationDate(date);
  out.setModificationDate(date);
  out.catalog.set(PDFName.of('Lang'), PDFString.of('fr-FR'));

  // 7. Traitements de document.
  let compression: CompressionStats | null = null;
  if (settings.quality === 'web' && !opts.preview) {
    report('Recompression des images', 0.74);
    compression = await recompressImages(out, (r) => report('Recompression des images', 0.74 + r * 0.14));
  }
  checkAbort(signal);
  if (archive) {
    report('Conformité PDF/A-2b', 0.9);
    await applyPdfA(out, {
      title: model.title,
      author: model.metadata.author,
      subject: model.metadata.subject,
      keywords: model.metadata.keywords,
      creator: CREATOR,
      producer: PRODUCER,
      date,
    });
  }
  const protect = opts.protect && !opts.preview && !archive ? opts.protect : null;
  if (protect) {
    report('Chiffrement (AES-256)', 0.92);
    await protectPdf(out, protect);
  }
  report('Écriture du fichier', 0.93);
  // Un document chiffré s'écrit sans flux d'objets (chaînes chiffrées une à une).
  const bytes = await out.save({ useObjectStreams: settings.quality === 'web' && !opts.preview && !protect, addDefaultPage: false, updateFieldAppearances: false });
  report('Terminé', 1);
  return {
    bytes,
    warnings,
    compression,
    ocrPages: ocrWords.size,
    rasterizedPages: rasterized,
    redactedPages: redacted.size + vectorRedaction.size,
    nativeEdits,
  };
}

export function isAbortError(err: unknown): boolean {
  return (err as { name?: string })?.name === 'AbortError';
}
