import { AlertTriangle, MousePointerClick, ArrowDownToLine } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getPageCanvas } from '@/engine/canvasRegistry';
import {
  baseToFinalRect,
  clampRectToBounds,
  croppedSize,
  inflateRect,
  finalSize,
  finalToBasePoint,
  rectFromPoints,
  rectsIntersect,
  rotationCss,
} from '@/engine/geometry';
import { pressureWidth, simplifyPoints } from '@/engine/ink';
import type { TextBlock } from '@/engine/text';
import { THIN_TEXT_LAYER, usePageText } from '@/hooks/usePageText';
import { markOcrOffered, ocrKey, recognizePageText, useOcrText } from '@/engine/ocrText';
import { useRenderSource } from '@/hooks/useErasedPage';
import { useIsCoarse } from '@/hooks/useMedia';
import { sampleRegionColors } from '@/lib/color';
import { cn } from '@/lib/cn';
import { MOD_LABEL, isTypingTarget, modKey } from '@/lib/platform';
import { copyText } from '@/state/clipboardActions';
import { addElement, deleteElements, setElementRects, updateElement } from '@/state/commands';
import { getDoc, useDocStore } from '@/state/documentStore';
import { createInk, createLink, createMarkup, createMeasure, createNote, createShape, createStamp, createText } from '@/state/factories';
import { guessLinkTarget } from '@/engine/links';
import { authorName, useSettings } from '@/state/settingsStore';
import { pushFollowingText } from '@/state/flowActions';
import { autoHeight, textElementFromBlock, textOverflow } from '@/state/textOps';
import { toast } from '@/state/toastStore';
import type { Branding, DocumentModel, LinkTarget, PageElement, PageModel, Point, Rect, TextElement } from '@/state/types';
import { useUiStore } from '@/state/uiStore';
import { PageProposals } from '@/components/ai/PageProposals';
import { BrandingLayer } from './BrandingLayer';
import { ElementsLayer, MeasureBody } from './ElementView';
import { measureFrame, snapAngle } from '@/engine/measure';
import { extractTable } from '@/engine/tables';
import {
  HANDLE_CURSOR,
  handlePoint,
  handlesFor,
  hitBlock,
  hitElement,
  hitHandle,
  keepsAspect,
  lineAt,
  partsToMarkupGeometry,
  replacedFragments,
  resizeRect,
  snapMarkupToLines,
  type Handle,
} from './interaction';
import { NotePopover } from './NotePopover';
import { PageCanvas } from './PageCanvas';
import { TextEditor } from './TextEditor';
import { FormLayer } from './FormLayer';
import { SearchHighlights } from '@/components/search/SearchPanel';

type Gesture =
  | { type: 'move'; start: Point; orig: { id: string; rect: Rect }[]; key: string; moved: boolean }
  | { type: 'resize'; el: PageElement; handle: Handle; start: Point; key: string }
  | { type: 'marquee'; start: Point; additive: boolean }
  | { type: 'markup'; kind: 'highlight' | 'underline' | 'strike'; start: Point }
  | { type: 'shape'; start: Point }
  | { type: 'measure'; start: Point; kind: 'distance' | 'area' }
  | { type: 'tablepick'; start: Point }
  | { type: 'link'; start: Point }
  | { type: 'textbox'; start: Point }
  | { type: 'ink'; points: InkPoint[]; pointerId: number; live: LiveInk }
  | { type: 'erase'; ids: Set<string>; pointerId: number }
  | { type: 'pan'; x: number; y: number; left: number; top: number; scroller: HTMLElement };

type Draft =
  | { type: 'rect'; rect: Rect; style: 'marquee' | 'shape' | 'textbox' | 'table' | 'link' }
  | { type: 'measure'; kind: 'distance' | 'area'; pts: Point[] }
  | { type: 'markup'; kind: 'highlight' | 'underline' | 'strike'; parts: Rect[] };

type Hover = { kind: 'element'; id: string } | { kind: 'block'; block: TextBlock } | { kind: 'handle'; handle: Handle } | null;

interface Props {
  page: PageModel;
  pageIndex: number;
  total: number;
  scale: number;
  branding: Branding;
  docMeta: Pick<DocumentModel, 'title' | 'metadata'>;
  fileName: string;
}

const DRAG_THRESHOLD_PX = 3;

/** Points d'une mesure en cours : segment (angle contraint avec Maj) ou rectangle. */
function measureGesturePoints(a: Point, b: Point, kind: 'distance' | 'area', snap: boolean): Point[] {
  if (kind === 'distance') return [a, snap ? snapAngle(a, b) : b];
  return [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
}

/** Point de tracé (pt) avec pression du stylet. */
type InkPoint = Point & { p?: number };

/** Outils où, une fois un stylet détecté, le doigt fait défiler au lieu de dessiner. */
const STYLUS_TOOLS = new Set(['draw', 'highlight', 'underline', 'strike', 'shape', 'measure']);

/**
 * Tracé en direct à faible latence : canvas « désynchronisé » (rendu hors du
 * cycle du compositeur), échantillons fusionnés du stylet et prédiction du
 * point suivant sur une seconde couche effacée à chaque événement.
 */
interface LiveInk {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  pred: HTMLCanvasElement;
  pctx: CanvasRenderingContext2D;
  /** Pixels du canvas par point. */
  k: number;
  predBox: [number, number, number, number] | null;
}

const MAX_LIVE_PIXELS = 8_000_000;
const RAW_UPDATES = typeof window !== 'undefined' && 'onpointerrawupdate' in window;

function createLiveInk(host: HTMLElement, widthPt: number, heightPt: number, scale: number, color: string): LiveInk | null {
  let k = scale * Math.min(window.devicePixelRatio || 1, 4);
  const px = widthPt * heightPt * k * k;
  if (px > MAX_LIVE_PIXELS) k *= Math.sqrt(MAX_LIVE_PIXELS / px);
  const make = (desync: boolean) => {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(widthPt * k));
    c.height = Math.max(1, Math.round(heightPt * k));
    c.className = 'pointer-events-none absolute top-0 left-0';
    c.style.width = `${widthPt * scale}px`;
    c.style.height = `${heightPt * scale}px`;
    const ctx = c.getContext('2d', { desynchronized: desync, alpha: true }) as CanvasRenderingContext2D | null;
    if (!ctx) return null;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    host.appendChild(c);
    return { c, ctx };
  };
  const main = make(true);
  const pred = make(true);
  if (!main || !pred) return null;
  pred.ctx.globalAlpha = 0.55;
  return { canvas: main.c, ctx: main.ctx, pred: pred.c, pctx: pred.ctx, k, predBox: null };
}

function disposeLiveInk(live: LiveInk): void {
  for (const c of [live.canvas, live.pred]) {
    c.width = 0;
    c.remove();
  }
}

/** Distance d'un point aux segments d'un tracé (pt). */
function inkDistance(el: PageElement, p: Point): number {
  if (el.type !== 'ink') return Infinity;
  const { x, y, w, h } = el.rect;
  let best = Infinity;
  for (const s of el.strokes) {
    for (let i = 0; i < s.points.length; i++) {
      const ax = x + s.points[i][0] * w;
      const ay = y + s.points[i][1] * h;
      const [bx, by] = i + 1 < s.points.length ? [x + s.points[i + 1][0] * w, y + s.points[i + 1][1] * h] : [ax, ay];
      const dx = bx - ax;
      const dy = by - ay;
      const t = dx || dy ? Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / (dx * dx + dy * dy))) : 0;
      best = Math.min(best, Math.hypot(p.x - (ax + t * dx), p.y - (ay + t * dy)));
    }
  }
  return best;
}

/**
 * Outils « au tap » : au doigt, glisser fait défiler la page (le navigateur
 * gère le défilement). Les outils de tracé capturent le geste.
 */
const PAN_TOOLS = new Set(['select', 'hand', 'text', 'note', 'stamp', 'image', 'signature']);

export const PageView = memo(function PageView({ page, pageIndex, total, scale, branding, docMeta, fileName }: Props) {
  const outerRef = useRef<HTMLDivElement>(null);
  const tool = useUiStore((s) => s.tool);
  const spaceHeld = useUiStore((s) => s.spaceHeld);
  const selectedIds = useUiStore((s) => s.selectedElementIds);
  const editingId = useUiStore((s) => s.editingTextId);
  const toolOptions = useUiStore((s) => s.toolOptions);
  const isActive = useUiStore((s) => s.activePageId === page.id);
  const tablePick = useUiStore((s) => s.tablePick);
  const pageText = usePageText(page.source, true);
  const render = useRenderSource(page);
  // Les masques des blocs effacés ne tombent qu'une fois la page effacée affichée.
  const [drawnSource, setDrawnSource] = useState<string | null>(null);
  const onCanvasRendered = useCallback((s: { sourceId: string }) => setDrawnSource(s.sourceId), []);
  const erasedShown = drawnSource !== null && drawnSource === render.source?.sourceId ? render.erased : undefined;
  const [hover, setHover] = useState<Hover>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [focusNote, setFocusNote] = useState<string | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null);
  const inkHostRef = useRef<HTMLDivElement>(null);
  const [erasing, setErasing] = useState<string[]>([]);
  const lastDoubleTap = useRef(0);
  const coarse = useIsCoarse();

  // Un bloc converti ou un outil changé invalide le survol courant.
  useEffect(() => setHover(null), [page.elements, tool, editingId]);

  // Ctrl+C sur un bloc du PDF survolé (rien de sélectionné) : copie son texte.
  useEffect(() => {
    if (hover?.kind !== 'block' || hover.block.id === 'line' || selectedIds.length || editingId) return;
    const block = hover.block;
    const onKey = (e: KeyboardEvent) => {
      if (!modKey(e) || e.key.toLowerCase() !== 'c' || isTypingTarget(e.target)) return;
      e.preventDefault();
      copyText(block.rawText, { fontFamily: 'inter', fontWeight: 400, italic: false, fontSize: block.size, lineHeight: block.lineHeight, letterSpacing: 0, color: '#111827', align: block.align });
      toast.success('Texte copié', block.rawText.length > 60 ? `${block.rawText.slice(0, 60)}…` : block.rawText);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hover, selectedIds.length, editingId]);

  const final = finalSize(page);
  const crop = croppedSize(page);
  // Doigt : zones de saisie plus larges (poignées, éléments fins).
  const tolerance = (coarse ? 11 : 5) / scale;
  const replaced = useMemo(() => replacedFragments(page), [page]);
  const selectedOnPage = useMemo(() => page.elements.filter((e) => selectedIds.includes(e.id)), [page.elements, selectedIds]);
  const editingEl = page.elements.find((e) => e.id === editingId && e.type === 'text') as TextElement | undefined;

  const toBase = useCallback(
    (clientX: number, clientY: number): Point => {
      const r = outerRef.current!.getBoundingClientRect();
      return finalToBasePoint({ x: (clientX - r.left) / scale, y: (clientY - r.top) / scale }, page);
    },
    [page, scale],
  );

  const clampPoint = (p: Point): Point => ({ x: Math.min(page.width, Math.max(0, p.x)), y: Math.min(page.height, Math.max(0, p.y)) });

  const startEditingBlock = useCallback(
    async (block: TextBlock) => {
      try {
        const el = await textElementFromBlock(page, block, authorName(), pageText);
        addElement(page.id, el, 'Modifier un bloc de texte');
        useUiStore.getState().setEditingText(el.id);
      } catch (err) {
        toast.error('Édition impossible', err instanceof Error ? err.message : String(err));
      }
    },
    [page, pageText],
  );

  /** Page sans couche texte : propose (une fois) la reconnaissance OCR de ses blocs. */
  const offerOcr = () => {
    const src = page.source;
    if (!src || !pageText || pageText.charCount >= THIN_TEXT_LAYER) return;
    if (useOcrText.getState().pages[ocrKey(src.sourceId, src.index)] || !markOcrOffered(src.sourceId, src.index)) return;
    toast.info('Page sans texte sélectionnable', 'Scan ou image : reconnaître le texte pour le modifier ?', {
      label: 'Reconnaître (OCR)',
      run: () => void recognizePageText(src.sourceId, src.index, useSettings.getState().exportSettings.ocrLanguage).catch(() => undefined),
    });
  };

  const sampleBackground = (r: Rect): string => {
    const entry = getPageCanvas(page.id);
    const ctx = entry?.canvas.getContext('2d', { willReadFrequently: true });
    if (!entry || !ctx) return toolOptions.shapeFill;
    const s = entry.scale;
    const ring = 3;
    const sample = sampleRegionColors(ctx, (r.x - ring) * s, (r.y - ring) * s, (r.w + ring * 2) * s, (r.h + ring * 2) * s);
    return sample?.background.toUpperCase() ?? toolOptions.shapeFill;
  };

  /* -------------------------------------------------------------- */
  /* Pointeur                                                        */
  /* -------------------------------------------------------------- */

  /** Pression d'un échantillon de stylet (0 pendant un contact : appui normal). */
  const penPressure = (ev: PointerEvent) => (ev.pressure > 0 ? ev.pressure : 0.5);

  const drawInkSegment = (live: LiveInk, a: InkPoint, b: InkPoint) => {
    const { ctx, k } = live;
    const width = a.p !== undefined && b.p !== undefined ? pressureWidth((a.p + b.p) / 2, toolOptions.inkWidth) : toolOptions.inkWidth;
    ctx.lineWidth = Math.max(0.5, width * k);
    ctx.beginPath();
    ctx.moveTo(a.x * k, a.y * k);
    ctx.lineTo(b.x * k + (a === b ? 0.01 : 0), b.y * k);
    ctx.stroke();
  };

  /** Ajoute les échantillons d'un événement (fusionnés) et dessine la prédiction. */
  const appendInk = (ev: PointerEvent) => {
    const g = gesture.current;
    if (!g || g.type !== 'ink' || ev.pointerId !== g.pointerId) return;
    const coalesced = typeof ev.getCoalescedEvents === 'function' ? ev.getCoalescedEvents() : [];
    const samples = coalesced.length ? coalesced : [ev];
    const pen = ev.pointerType === 'pen';
    for (const ce of samples) {
      const q = clampPoint(toBase(ce.clientX, ce.clientY));
      const last = g.points[g.points.length - 1];
      if (Math.hypot(q.x - last.x, q.y - last.y) * scale < 0.6) continue;
      const pt: InkPoint = { ...q, p: pen ? penPressure(ce) : undefined };
      drawInkSegment(g.live, last, pt);
      g.points.push(pt);
    }
    // Prédiction (quelques ms d'avance) : effacée et redessinée à chaque échantillon.
    const live = g.live;
    if (live.predBox) {
      const [x0, y0, x1, y1] = live.predBox;
      live.pctx.clearRect(x0, y0, x1 - x0, y1 - y0);
      live.predBox = null;
    }
    const predicted = typeof ev.getPredictedEvents === 'function' ? ev.getPredictedEvents() : [];
    if (predicted.length && ev.type !== 'pointerup') {
      const last = g.points[g.points.length - 1];
      const k = live.k;
      const width = (last.p !== undefined ? pressureWidth(last.p, toolOptions.inkWidth) : toolOptions.inkWidth) * k;
      let x0 = last.x * k;
      let y0 = last.y * k;
      let x1 = x0;
      let y1 = y0;
      live.pctx.lineWidth = Math.max(0.5, width);
      live.pctx.beginPath();
      live.pctx.moveTo(last.x * k, last.y * k);
      for (const pe of predicted) {
        const q = clampPoint(toBase(pe.clientX, pe.clientY));
        live.pctx.lineTo(q.x * k, q.y * k);
        x0 = Math.min(x0, q.x * k);
        y0 = Math.min(y0, q.y * k);
        x1 = Math.max(x1, q.x * k);
        y1 = Math.max(y1, q.y * k);
      }
      live.pctx.stroke();
      const m = width + 2;
      live.predBox = [x0 - m, y0 - m, x1 + m, y1 + m];
    }
  };

  /** Gomme du stylet : tracés touchés (supprimés au relâchement). */
  const eraseAt = (p: Point) => {
    const g = gesture.current;
    if (!g || g.type !== 'erase') return;
    let changed = false;
    for (const el of page.elements) {
      if (el.type !== 'ink' || el.locked || g.ids.has(el.id)) continue;
      if (inkDistance(el, p) <= Math.max(6 / scale, el.width * 1.5)) {
        g.ids.add(el.id);
        changed = true;
      }
    }
    if (changed) setErasing([...g.ids]);
  };

  // Stylet : pointerrawupdate livre les échantillons dès leur arrivée, avant
  // le cadencement des événements pointermove sur l'affichage.
  useEffect(() => {
    const el = outerRef.current;
    if (!el || !RAW_UPDATES) return;
    const onRaw = (ev: Event) => appendInk(ev as PointerEvent);
    el.addEventListener('pointerrawupdate', onRaw);
    return () => el.removeEventListener('pointerrawupdate', onRaw);
  });

  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('[data-page-ignore]')) return;
    const ui = useUiStore.getState();
    if (e.pointerType === 'pen' && !ui.penDetected) ui.setPenDetected(true);
    // Un geste est en cours (stylet posé) : un second contact est une paume.
    if (gesture.current) return;
    // Stylet : bouton latéral ou bout gomme = gomme des tracés.
    if (tool === 'draw' && e.pointerType === 'pen' && (e.buttons & 34) !== 0) {
      gesture.current = { type: 'erase', ids: new Set(), pointerId: e.pointerId };
      eraseAt(toBase(e.clientX, e.clientY));
      e.preventDefault();
      return;
    }
    if (e.button !== 0 || spaceHeld || tool === 'hand') return;
    // Stylet détecté : sur les outils de tracé, le doigt fait défiler la page.
    if (ui.penDetected && e.pointerType === 'touch' && STYLUS_TOOLS.has(tool)) {
      const scroller = outerRef.current?.closest<HTMLElement>('.mz-workspace-grid');
      if (scroller) gesture.current = { type: 'pan', x: e.clientX, y: e.clientY, left: scroller.scrollLeft, top: scroller.scrollTop, scroller };
      return;
    }
    if (!isActive) ui.setActivePage(page.id);
    const p = toBase(e.clientX, e.clientY);
    const author = authorName();

    // Encadrer un tableau (export Excel) : prioritaire sur l'outil courant.
    if (ui.tablePick) {
      gesture.current = { type: 'tablepick', start: clampPoint(p) };
      e.preventDefault();
      return;
    }

    if (tool === 'select' || tool === 'text' || tool === 'signature' || tool === 'image') {
      if (selectedOnPage.length === 1) {
        const handle = hitHandle(selectedOnPage[0], p, tolerance * 1.4);
        if (handle) {
          gesture.current = { type: 'resize', el: selectedOnPage[0], handle, start: p, key: `resize:${Date.now()}` };
          e.preventDefault();
          return;
        }
      }
      const hit = hitElement(page.elements, p, tolerance);
      if (hit) {
        if (tool === 'text' && hit.type === 'text') {
          ui.selectElements([hit.id], page.id);
          ui.setEditingText(hit.id);
          return;
        }
        let ids = selectedIds;
        if (e.shiftKey) ids = selectedIds.includes(hit.id) ? selectedIds.filter((i) => i !== hit.id) : [...selectedIds, hit.id];
        else if (!selectedIds.includes(hit.id)) ids = [hit.id];
        ui.selectElements(ids, page.id);
        if (hit.type === 'note') setFocusNote(null);
        const movable = page.elements.filter((el) => ids.includes(el.id) && !el.locked);
        if (movable.length) {
          gesture.current = {
            type: 'move',
            start: p,
            orig: movable.map((m) => ({ id: m.id, rect: m.rect })),
            key: `move:${Date.now()}`,
            moved: false,
          };
        }
        e.preventDefault();
        return;
      }
      if (tool === 'text') {
        const block = pageText ? hitBlock(pageText.blocks, replaced, p) : null;
        if (block) {
          void startEditingBlock(block);
          return;
        }
        offerOcr();
        gesture.current = { type: 'textbox', start: p };
        return;
      }
      if (!e.shiftKey) ui.selectElements([], page.id);
      gesture.current = { type: 'marquee', start: p, additive: e.shiftKey };
      return;
    }

    if (tool === 'highlight' || tool === 'underline' || tool === 'strike') {
      gesture.current = { type: 'markup', kind: tool, start: p };
      e.preventDefault();
      return;
    }
    if (tool === 'shape') {
      gesture.current = { type: 'shape', start: p };
      return;
    }
    if (tool === 'link') {
      gesture.current = { type: 'link', start: clampPoint(p) };
      return;
    }
    if (tool === 'measure') {
      gesture.current = { type: 'measure', start: clampPoint(p), kind: toolOptions.measureKind };
      e.preventDefault();
      return;
    }
    if (tool === 'draw') {
      const live = inkHostRef.current ? createLiveInk(inkHostRef.current, page.width, page.height, scale, toolOptions.inkColor) : null;
      if (!live) return;
      const pt: InkPoint = { ...clampPoint(p), p: e.pointerType === 'pen' ? penPressure(e.nativeEvent) : undefined };
      gesture.current = { type: 'ink', points: [pt], pointerId: e.pointerId, live };
      drawInkSegment(live, pt, pt);
      e.preventDefault();
      return;
    }
    if (tool === 'note') {
      const note = createNote(p.x, p.y, author);
      note.rect = clampRectToBounds(note.rect, page.width, page.height);
      addElement(page.id, note);
      setFocusNote(note.id);
      return;
    }
    if (tool === 'stamp') {
      const stamp = createStamp(toolOptions.stampPreset, p, author, toolOptions.stampPreset === 'custom' ? toolOptions.stampLabel : undefined);
      stamp.rect = clampRectToBounds(stamp.rect, page.width, page.height);
      addElement(page.id, stamp);
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const g = gesture.current;
    const p = toBase(e.clientX, e.clientY);
    if (!g) {
      if (e.buttons) return;
      updateHover(p);
      return;
    }
    const distPx = (a: Point) => Math.hypot(a.x - p.x, a.y - p.y) * scale;
    switch (g.type) {
      case 'move': {
        if (!g.moved && distPx(g.start) < DRAG_THRESHOLD_PX) return;
        g.moved = true;
        const dx = p.x - g.start.x;
        const dy = p.y - g.start.y;
        setElementRects(
          g.orig.map((o) => ({ id: o.id, rect: { ...o.rect, x: o.rect.x + dx, y: o.rect.y + dy } })),
          g.orig.length > 1 ? `Déplacer ${g.orig.length} éléments` : 'Déplacer',
          g.key,
        );
        break;
      }
      case 'resize': {
        const dx = p.x - g.start.x;
        const dy = p.y - g.start.y;
        const aspect = keepsAspect(g.el) !== e.shiftKey;
        const next = resizeRect(g.el.rect, g.handle, dx, dy, aspect);
        if (g.el.type === 'text') {
          updateElement<TextElement>(
            g.el.id,
            (d) => {
              d.rect.x = next.x;
              d.rect.w = Math.max(8, next.w);
              d.rect.h = autoHeight(d.text, d.style, d.rect.w, d.runs);
            },
            'Redimensionner',
            g.key,
          );
        } else {
          setElementRects([{ id: g.el.id, rect: next }], 'Redimensionner', g.key);
        }
        break;
      }
      case 'marquee':
      case 'shape':
      case 'textbox': {
        const rect = rectFromPoints(g.start, clampPoint(p));
        setDraft({ type: 'rect', rect, style: g.type });
        break;
      }
      case 'tablepick': {
        setDraft({ type: 'rect', rect: rectFromPoints(g.start, clampPoint(p)), style: 'table' });
        break;
      }
      case 'link': {
        setDraft({ type: 'rect', rect: rectFromPoints(g.start, clampPoint(p)), style: 'link' });
        break;
      }
      case 'markup': {
        const parts = (toolOptions.snapToText && pageText && snapMarkupToLines(pageText.lines, g.start, p)) || [rectFromPoints(g.start, clampPoint(p))];
        setDraft({ type: 'markup', kind: g.kind, parts });
        break;
      }
      case 'measure': {
        setDraft({ type: 'measure', kind: g.kind, pts: measureGesturePoints(g.start, clampPoint(p), g.kind, e.shiftKey) });
        break;
      }
      case 'ink': {
        // Avec pointerrawupdate, les échantillons arrivent par l'écouteur natif.
        if (!RAW_UPDATES) appendInk(e.nativeEvent);
        break;
      }
      case 'erase': {
        eraseAt(p);
        break;
      }
      case 'pan': {
        g.scroller.scrollLeft = g.left - (e.clientX - g.x);
        g.scroller.scrollTop = g.top - (e.clientY - g.y);
        break;
      }
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const g = gesture.current;
    gesture.current = null;
    setDraft(null);
    // Double-tap tactile (les navigateurs mobiles n'émettent pas toujours dblclick).
    if (e.pointerType === 'touch' && g && (g.type === 'marquee' || (g.type === 'move' && !g.moved))) {
      const now = performance.now();
      const last = lastTap.current;
      if (last && now - last.t < 340 && Math.hypot(last.x - e.clientX, last.y - e.clientY) < 28) {
        lastTap.current = null;
        lastDoubleTap.current = now;
        openAt(e.clientX, e.clientY);
        return;
      }
      lastTap.current = { t: now, x: e.clientX, y: e.clientY };
    }
    if (!g) return;
    const p = clampPoint(toBase(e.clientX, e.clientY));
    const author = authorName();
    const ui = useUiStore.getState();
    const isClick = (start: Point) => Math.hypot(start.x - p.x, start.y - p.y) * scale < DRAG_THRESHOLD_PX;
    switch (g.type) {
      case 'move':
      case 'resize':
        useDocStore.getState().seal();
        break;
      case 'marquee': {
        if (isClick(g.start)) return;
        const r = rectFromPoints(g.start, p);
        const hits = page.elements.filter((el) => rectsIntersect(el.rect, r)).map((el) => el.id);
        ui.selectElements(g.additive ? [...new Set([...selectedIds, ...hits])] : hits, page.id);
        break;
      }
      case 'tablepick': {
        if (isClick(g.start)) return;
        const region = rectFromPoints(g.start, p);
        const rows = pageText ? extractTable(pageText.fragments, region) : [];
        if (!rows.length) {
          toast.info('Aucun texte dans cette zone', 'Encadrez le tableau entier, titres de colonnes compris. Page scannée : lancez d’abord la reconnaissance du texte.');
          return;
        }
        ui.setTableResult({ pageIndex, rows });
        break;
      }
      case 'measure': {
        if (isClick(g.start)) {
          toast.info('Mesurer', g.kind === 'distance' ? 'Glissez d’un point à l’autre pour mesurer une distance (Maj : angle droit).' : 'Glissez en diagonale pour mesurer la surface d’un rectangle.');
          return;
        }
        const pts = measureGesturePoints(g.start, p, g.kind, e.shiftKey);
        addElement(page.id, createMeasure(g.kind, pts, author), g.kind === 'distance' ? 'Mesurer une distance' : 'Mesurer une surface', { select: false });
        // Première mesure d'une page sans échelle : comment obtenir des valeurs réelles.
        if (!page.scale && !page.elements.some((el) => el.type === 'measure')) {
          toast.info('Échelle 1:1 (papier)', 'Pour des valeurs réelles, choisissez l’échelle du plan dans l’inspecteur de page, ou sélectionnez une mesure posée sur une cote connue et saisissez sa valeur.', {
            label: 'Régler l’échelle',
            run: () => {
              ui.setRightOpen(true);
              ui.setInspectorTab('page');
            },
          });
        }
        break;
      }
      case 'link': {
        // Clic : la ligne de texte sous le pointeur ; glisser : la zone encadrée.
        const line = isClick(g.start) ? pageText?.lines.find((l) => p.x >= l.rect.x - 1 && p.x <= l.rect.x + l.rect.w + 1 && p.y >= l.rect.y - 1 && p.y <= l.rect.y + l.rect.h + 1) : null;
        const r = line ? line.rect : isClick(g.start) ? null : rectFromPoints(g.start, p);
        if (!r || r.w < 3 || r.h < 3) {
          toast.info('Lien', 'Encadrez le texte à rendre cliquable (adresse web, renvoi « page 12 »…), ou cliquez sur une ligne de texte.');
          return;
        }
        const inside = pageText ? pageText.fragments.filter((f) => {
          const cx = f.x + f.w / 2;
          const cy = f.top + f.h / 2;
          return cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h;
        }) : [];
        const covered = inside.sort((a, b) => a.top - b.top || a.x - b.x).map((f) => f.str).join(' ');
        const guess = guessLinkTarget(covered);
        const pages = getDoc()?.pages ?? [];
        const target: LinkTarget =
          guess && 'url' in guess ? { kind: 'url', url: guess.url } : guess && pages[guess.pageNumber - 1] ? { kind: 'page', pageId: pages[guess.pageNumber - 1].id } : { kind: 'url', url: '' };
        const link = createLink(clampRectToBounds(inflateRect(r, 1, 1), page.width, page.height), author, target);
        addElement(page.id, link, 'Ajouter un lien');
        ui.setTool('select');
        ui.setRightOpen(true);
        if (guess) toast.success('Lien créé', 'url' in guess ? guess.url.replace(/^(https?:\/\/|mailto:)/, '') : `Vers la page ${guess.pageNumber}`);
        break;
      }
      case 'shape': {
        const r = isClick(g.start) ? { x: p.x - 40, y: p.y - 12, w: 80, h: 24 } : rectFromPoints(g.start, p);
        if (r.w < 2 || r.h < 2) return;
        addElement(page.id, createShape(clampRectToBounds(r, page.width, page.height), author, sampleBackground(r)), 'Ajouter un masque');
        ui.setTool('select');
        break;
      }
      case 'textbox': {
        const w = isClick(g.start) ? 220 : Math.max(40, Math.abs(p.x - g.start.x));
        const x = isClick(g.start) ? g.start.x : Math.min(g.start.x, p.x);
        const style = { fontSize: 11 };
        const el = createText({ x, y: Math.min(g.start.y, p.y), w: Math.min(w, page.width - x), h: 16 }, author, '', style);
        el.rect.h = autoHeight('', el.style, el.rect.w);
        el.rect = clampRectToBounds(el.rect, page.width, page.height);
        addElement(page.id, el, 'Ajouter un bloc de texte');
        ui.setEditingText(el.id);
        break;
      }
      case 'markup': {
        let parts: Rect[] | null = null;
        if (isClick(g.start)) {
          const line = pageText ? lineAt(pageText.lines, p) : null;
          if (line) parts = [line.rect];
        } else {
          parts = (toolOptions.snapToText && pageText && snapMarkupToLines(pageText.lines, g.start, p)) || [rectFromPoints(g.start, p)];
        }
        if (!parts || !parts.length) return;
        const geo = partsToMarkupGeometry(parts);
        if (geo.rect.w < 1 || geo.rect.h < 1) return;
        addElement(page.id, createMarkup(g.kind, geo.rect, geo.parts, author, toolOptions.markupColors[g.kind]));
        break;
      }
      case 'ink': {
        appendInk(e.nativeEvent);
        const pen = g.points.some((q) => q.p !== undefined);
        const pts = simplifyPoints(g.points, pen ? 0.12 : 0.25);
        const ink = createInk([pts], author, { color: toolOptions.inkColor, width: toolOptions.inkWidth });
        if (ink) addElement(page.id, ink, 'Dessin à main levée');
        // Le canvas en direct disparaît une fois le tracé définitif affiché.
        const live = g.live;
        requestAnimationFrame(() => requestAnimationFrame(() => disposeLiveInk(live)));
        break;
      }
      case 'erase': {
        if (g.ids.size) deleteElements([...g.ids]);
        setErasing([]);
        break;
      }
    }
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('[data-page-ignore]')) return;
    // Le navigateur peut émettre un dblclick après notre double-tap tactile.
    if (performance.now() - lastDoubleTap.current < 700) return;
    openAt(e.clientX, e.clientY);
  };

  /** Double-clic ou double-tap : éditer le bloc (ou la note) sous le pointeur. */
  const openAt = (clientX: number, clientY: number) => {
    if (tool !== 'select') return;
    const p = toBase(clientX, clientY);
    const hit = hitElement(page.elements, p, tolerance);
    const ui = useUiStore.getState();
    if (hit?.type === 'text') {
      ui.selectElements([hit.id], page.id);
      ui.setEditingText(hit.id);
      return;
    }
    if (hit?.type === 'note') {
      setFocusNote(hit.id);
      return;
    }
    if (!hit && pageText) {
      const block = hitBlock(pageText.blocks, replaced, p);
      if (block) void startEditingBlock(block);
    }
  };

  const updateHover = (p: Point) => {
    let next: Hover = null;
    if (tool === 'select' || tool === 'text') {
      if (selectedOnPage.length === 1) {
        const h = hitHandle(selectedOnPage[0], p, tolerance * 1.4);
        if (h) next = { kind: 'handle', handle: h };
      }
      if (!next) {
        const el = hitElement(page.elements, p, tolerance);
        if (el) next = { kind: 'element', id: el.id };
      }
      if (!next && pageText) {
        const block = hitBlock(pageText.blocks, replaced, p);
        if (block) next = { kind: 'block', block };
      }
    } else if (tool === 'highlight' || tool === 'underline' || tool === 'strike') {
      const line = pageText ? lineAt(pageText.lines, p) : null;
      if (line) next = { kind: 'block', block: { id: 'line', rect: line.rect } as TextBlock };
    }
    setHover((prev) => {
      if (prev === next) return prev;
      if (prev && next && prev.kind === next.kind) {
        if (prev.kind === 'element' && next.kind === 'element' && prev.id === next.id) return prev;
        if (prev.kind === 'block' && next.kind === 'block' && prev.block.rect === next.block.rect) return prev;
        if (prev.kind === 'handle' && next.kind === 'handle' && prev.handle === next.handle) return prev;
      }
      return next;
    });
  };

  /* -------------------------------------------------------------- */
  /* Rendu                                                           */
  /* -------------------------------------------------------------- */

  const cursor = (() => {
    if (tablePick) return 'crosshair';
    if (spaceHeld || tool === 'hand') return undefined;
    if (hover?.kind === 'handle') return HANDLE_CURSOR[hover.handle];
    switch (tool) {
      case 'select':
        if (hover?.kind === 'element') return 'move';
        if (hover?.kind === 'block') return 'text';
        return 'default';
      case 'text':
        return 'text';
      case 'highlight':
      case 'underline':
      case 'strike':
        return hover?.kind === 'block' ? 'text' : 'crosshair';
      case 'note':
      case 'stamp':
        return 'copy';
      case 'draw':
      case 'shape':
      case 'measure':
        return 'crosshair';
      case 'link':
        return hover?.kind === 'block' ? 'pointer' : 'crosshair';
      default:
        return 'default';
    }
  })();

  const px = 1 / scale;
  const hoveredEl = hover?.kind === 'element' ? page.elements.find((e) => e.id === hover.id) : null;
  const singleNote = selectedOnPage.length === 1 && selectedOnPage[0].type === 'note' ? selectedOnPage[0] : null;
  const noteScreen = singleNote ? baseToFinalRect(singleNote.rect, page) : null;

  return (
    <div
      ref={outerRef}
      data-page-id={page.id}
      className={cn(
        'mz-page-shadow relative bg-white select-none',
        isActive && 'outline outline-1 outline-offset-4 outline-accent/40',
      )}
      style={{ width: final.w * scale, height: final.h * scale, cursor, touchAction: coarse && PAN_TOOLS.has(tool) ? 'pan-x pan-y' : 'none' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        const g = gesture.current;
        if (g?.type === 'ink') disposeLiveInk(g.live);
        gesture.current = null;
        setDraft(null);
        setErasing([]);
      }}
      onPointerLeave={() => !gesture.current && setHover(null)}
      onDoubleClick={onDoubleClick}
      onPointerDownCapture={(e) => {
        if ((e.button === 0 || e.pointerType === 'pen') && !spaceHeld && tool !== 'hand' && !(e.target as HTMLElement).closest('[data-page-ignore]')) {
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        }
      }}
    >
      <div
        className="absolute top-0 left-0 overflow-hidden"
        style={{ width: crop.w * scale, height: crop.h * scale, transform: rotationCss(page.rotation, crop.w, crop.h, scale), transformOrigin: '0 0' }}
      >
        <div className="absolute" style={{ left: -page.crop.left * scale, top: -page.crop.top * scale, width: page.width * scale, height: page.height * scale }}>
          <PageCanvas pageId={page.id} source={render.source} width={page.width} height={page.height} scale={scale} onRendered={onCanvasRendered} />
          <div className="absolute top-0 left-0 origin-top-left" style={{ width: page.width, height: page.height, transform: `scale(${scale})` }}>
            <FormLayer page={page} />
            <ElementsLayer elements={page.elements} editingId={editingId} erased={erasedShown} pageScale={page.scale} />
            <SearchHighlights pageId={page.id} />

            {hover?.kind === 'block' && !draft && (
              <div
                className="pointer-events-none absolute rounded-[1px]"
                style={{
                  left: hover.block.rect.x - 2 * px,
                  top: hover.block.rect.y - 2 * px,
                  width: hover.block.rect.w + 4 * px,
                  height: hover.block.rect.h + 4 * px,
                  outline: `${px}px dashed rgb(99 102 241 / 0.75)`,
                  background: 'rgb(99 102 241 / 0.05)',
                }}
              />
            )}
            {hoveredEl && !selectedIds.includes(hoveredEl.id) && (
              <div
                className="pointer-events-none absolute"
                style={{
                  left: hoveredEl.rect.x,
                  top: hoveredEl.rect.y,
                  width: hoveredEl.rect.w,
                  height: hoveredEl.rect.h,
                  outline: `${px}px solid rgb(99 102 241 / 0.6)`,
                }}
              />
            )}

            {selectedOnPage.map((el) => {
              const overflow = el.type === 'text' ? textOverflow(el) : null;
              const color = overflow?.overflows ? '#F59E0B' : '#6366F1';
              return (
                <div key={`sel-${el.id}`} className="pointer-events-none absolute" style={{ left: 0, top: 0 }}>
                  {el.type === 'text' && el.mask?.enabled && (
                    <div
                      className="absolute"
                      style={{
                        left: el.mask.rect.x,
                        top: el.mask.rect.y,
                        width: el.mask.rect.w,
                        height: el.mask.rect.h,
                        outline: `${px}px dashed rgb(148 163 184 / 0.8)`,
                      }}
                    />
                  )}
                  <div
                    className={cn('absolute', coarse && !editingId && 'pointer-events-auto')}
                    style={{
                      left: el.rect.x,
                      top: el.rect.y,
                      width: el.rect.w,
                      height: el.rect.h,
                      outline: `${1.25 * px}px solid ${color}`,
                      // Au doigt, glisser un élément sélectionné le déplace au lieu de défiler.
                      touchAction: coarse ? 'none' : undefined,
                    }}
                  />
                  {overflow?.overflows && (
                    <div
                      className="absolute flex items-center gap-1 rounded bg-warning font-sans font-semibold whitespace-nowrap text-black"
                      style={{
                        left: el.rect.x,
                        top: el.rect.y - 16 * px,
                        fontSize: 10 * px,
                        padding: `${1 * px}px ${4 * px}px`,
                        lineHeight: `${12 * px}px`,
                        borderRadius: 3 * px,
                      }}
                    >
                      <AlertTriangle style={{ width: 9 * px, height: 9 * px }} />
                      Débordement
                      {overflow.excess > 0.2 && !editingId && selectedOnPage.length === 1 && (
                        <button
                          type="button"
                          data-page-ignore
                          className="pointer-events-auto ml-1 flex items-center gap-0.5 rounded bg-black/15 hover:bg-black/25"
                          style={{ padding: `0 ${3 * px}px`, borderRadius: 2 * px }}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            void pushFollowingText(el.id);
                          }}
                        >
                          <ArrowDownToLine style={{ width: 9 * px, height: 9 * px }} />
                          Décaler la suite
                        </button>
                      )}
                    </div>
                  )}
                  {selectedOnPage.length === 1 &&
                    !editingId &&
                    handlesFor(el).map((h) => {
                      const hp = handlePoint(el.rect, h);
                      const size = (coarse ? 13 : 7) * px;
                      return (
                        <div
                          key={h}
                          className={cn('absolute rounded-[1px] bg-white', coarse && 'pointer-events-auto')}
                          style={{
                            left: hp.x - size / 2,
                            top: hp.y - size / 2,
                            width: size,
                            height: size,
                            touchAction: coarse ? 'none' : undefined,
                            boxShadow: `0 0 0 ${1.25 * px}px ${color}`,
                          }}
                        />
                      );
                    })}
                </div>
              );
            })}

            {draft?.type === 'measure' && draft.pts.length >= 2 && (
              <MeasureBody el={{ kind: draft.kind, color: '#E11D48', ...measureFrame(draft.pts) }} scale={page.scale} draft />
            )}
            {draft?.type === 'rect' && (
              <div
                className="pointer-events-none absolute"
                style={{
                  left: draft.rect.x,
                  top: draft.rect.y,
                  width: draft.rect.w,
                  height: draft.rect.h,
                  outline: `${draft.style === 'table' ? 2 * px : px}px ${draft.style === 'shape' ? 'solid' : 'dashed'} ${draft.style === 'table' ? '#059669' : draft.style === 'link' ? '#3B82F6' : '#6366F1'}`,
                  background: draft.style === 'marquee' ? 'rgb(99 102 241 / 0.08)' : draft.style === 'shape' ? 'rgb(255 255 255 / 0.85)' : draft.style === 'table' ? 'rgb(16 185 129 / 0.08)' : draft.style === 'link' ? 'rgb(59 130 246 / 0.10)' : 'transparent',
                }}
              />
            )}
            {draft?.type === 'markup' &&
              draft.parts.map((r, i) => (
                <div
                  key={i}
                  className="pointer-events-none absolute"
                  style={
                    draft.kind === 'highlight'
                      ? { left: r.x, top: r.y, width: r.w, height: r.h, background: toolOptions.markupColors.highlight, opacity: 0.4, mixBlendMode: 'multiply' }
                      : {
                          left: r.x,
                          top: draft.kind === 'underline' ? r.y + r.h - 1.2 : r.y + r.h * 0.52 - 0.5,
                          width: r.w,
                          height: Math.max(0.8, r.h * 0.07),
                          background: toolOptions.markupColors[draft.kind],
                        }
                  }
                />
              ))}
            {erasing.length > 0 &&
              page.elements
                .filter((el) => erasing.includes(el.id))
                .map((el) => (
                  <div
                    key={`erase-${el.id}`}
                    className="pointer-events-none absolute rounded-[2px]"
                    style={{ left: el.rect.x, top: el.rect.y, width: el.rect.w, height: el.rect.h, background: 'rgb(244 63 94 / 0.12)', outline: `${px}px dashed rgb(244 63 94 / 0.8)` }}
                  />
                ))}

            {editingEl && <TextEditor key={editingEl.id} el={editingEl} />}
          </div>
          {/* Tracé en direct (canvas basse latence), en pixels CSS non mis à l'échelle. */}
          <div ref={inkHostRef} className="pointer-events-none absolute top-0 left-0" style={{ width: page.width * scale, height: page.height * scale }} />
        </div>
      </div>

      <div className="pointer-events-none absolute top-0 left-0 origin-top-left" style={{ width: final.w, height: final.h, transform: `scale(${scale})` }}>
        <BrandingLayer branding={branding} doc={docMeta} pageIndex={pageIndex} total={total} width={final.w} height={final.h} fileName={fileName} />
      </div>

      {hover?.kind === 'block' && tool === 'select' && !draft && !editingId && hover.block.id !== 'line' && (
        <div
          className="mz-pop pointer-events-none absolute z-10 flex items-center gap-1.5 rounded-md bg-elevated px-2 py-1 text-[11px] font-medium whitespace-nowrap text-fg"
          style={(() => {
            const r = baseToFinalRect(hover.block.rect, page);
            return { left: r.x * scale, top: Math.max(4, r.y * scale - 28) };
          })()}
        >
          <MousePointerClick className="size-3 text-accent-fg" />
          Double-cliquez pour modifier · {MOD_LABEL}+C pour copier
        </div>
      )}

      {singleNote && noteScreen && (
        <NotePopover
          note={singleNote}
          left={
            // S'ouvre vers l'intérieur de la page pour rester visible.
            noteScreen.x > final.w / 2 ? noteScreen.x * scale - 256 : noteScreen.x * scale + noteScreen.w * scale + 8
          }
          top={noteScreen.y * scale - 6}
          autoFocus={focusNote === singleNote.id || !singleNote.text}
        />
      )}

      <PageProposals page={page} scale={scale} />
    </div>
  );
});
