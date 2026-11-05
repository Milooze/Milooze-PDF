import { AlertTriangle, MousePointerClick } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getPageCanvas } from '@/engine/canvasRegistry';
import {
  baseToFinalRect,
  clampRectToBounds,
  croppedSize,
  finalSize,
  finalToBasePoint,
  rectFromPoints,
  rectsIntersect,
  rotationCss,
} from '@/engine/geometry';
import { inkPathD, simplifyPoints } from '@/engine/ink';
import type { TextBlock } from '@/engine/text';
import { usePageText } from '@/hooks/usePageText';
import { useRenderSource } from '@/hooks/useErasedPage';
import { useIsCoarse } from '@/hooks/useMedia';
import { sampleRegionColors } from '@/lib/color';
import { cn } from '@/lib/cn';
import { addElement, setElementRects, updateElement } from '@/state/commands';
import { useDocStore } from '@/state/documentStore';
import { createInk, createMarkup, createNote, createShape, createStamp, createText } from '@/state/factories';
import { authorName } from '@/state/settingsStore';
import { autoHeight, textElementFromBlock, textOverflow } from '@/state/textOps';
import { toast } from '@/state/toastStore';
import type { Branding, DocumentModel, PageElement, PageModel, Point, Rect, TextElement } from '@/state/types';
import { useUiStore } from '@/state/uiStore';
import { PageProposals } from '@/components/ai/PageProposals';
import { BrandingLayer } from './BrandingLayer';
import { ElementsLayer } from './ElementView';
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

type Gesture =
  | { type: 'move'; start: Point; orig: { id: string; rect: Rect }[]; key: string; moved: boolean }
  | { type: 'resize'; el: PageElement; handle: Handle; start: Point; key: string }
  | { type: 'marquee'; start: Point; additive: boolean }
  | { type: 'markup'; kind: 'highlight' | 'underline' | 'strike'; start: Point }
  | { type: 'shape'; start: Point }
  | { type: 'textbox'; start: Point }
  | { type: 'ink'; points: Point[] };

type Draft =
  | { type: 'rect'; rect: Rect; style: 'marquee' | 'shape' | 'textbox' }
  | { type: 'markup'; kind: 'highlight' | 'underline' | 'strike'; parts: Rect[] }
  | { type: 'ink'; points: Point[] };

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
  const lastDoubleTap = useRef(0);
  const coarse = useIsCoarse();

  // Un bloc converti ou un outil changé invalide le survol courant.
  useEffect(() => setHover(null), [page.elements, tool, editingId]);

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
        const el = await textElementFromBlock(page, block, authorName());
        addElement(page.id, el, 'Modifier un bloc de texte');
        useUiStore.getState().setEditingText(el.id);
      } catch (err) {
        toast.error('Édition impossible', err instanceof Error ? err.message : String(err));
      }
    },
    [page],
  );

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

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || spaceHeld || tool === 'hand') return;
    if ((e.target as HTMLElement).closest('[data-page-ignore]')) return;
    const ui = useUiStore.getState();
    if (!isActive) ui.setActivePage(page.id);
    const p = toBase(e.clientX, e.clientY);
    const author = authorName();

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
    if (tool === 'draw') {
      gesture.current = { type: 'ink', points: [p] };
      setDraft({ type: 'ink', points: [p] });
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
              d.rect.h = autoHeight(d.text, d.style, d.rect.w);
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
      case 'markup': {
        const parts = (toolOptions.snapToText && pageText && snapMarkupToLines(pageText.lines, g.start, p)) || [rectFromPoints(g.start, clampPoint(p))];
        setDraft({ type: 'markup', kind: g.kind, parts });
        break;
      }
      case 'ink': {
        const last = g.points[g.points.length - 1];
        if (Math.hypot(last.x - p.x, last.y - p.y) * scale < 1.5) return;
        g.points.push(clampPoint(p));
        setDraft({ type: 'ink', points: [...g.points] });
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
        const pts = simplifyPoints(g.points, 0.25);
        const ink = createInk([pts], author, { color: toolOptions.inkColor, width: toolOptions.inkWidth });
        if (ink) addElement(page.id, ink, 'Dessin à main levée');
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
        return 'crosshair';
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
        gesture.current = null;
        setDraft(null);
      }}
      onPointerLeave={() => !gesture.current && setHover(null)}
      onDoubleClick={onDoubleClick}
      onPointerDownCapture={(e) => {
        if (e.button === 0 && !spaceHeld && tool !== 'hand' && !(e.target as HTMLElement).closest('[data-page-ignore]')) {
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
            <ElementsLayer elements={page.elements} editingId={editingId} erased={erasedShown} />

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

            {draft?.type === 'rect' && (
              <div
                className="pointer-events-none absolute"
                style={{
                  left: draft.rect.x,
                  top: draft.rect.y,
                  width: draft.rect.w,
                  height: draft.rect.h,
                  outline: `${px}px ${draft.style === 'shape' ? 'solid' : 'dashed'} #6366F1`,
                  background: draft.style === 'marquee' ? 'rgb(99 102 241 / 0.08)' : draft.style === 'shape' ? 'rgb(255 255 255 / 0.85)' : 'transparent',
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
            {draft?.type === 'ink' && (
              <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={page.width} height={page.height}>
                <path
                  d={inkPathD([{ points: draft.points.map((q) => [q.x, q.y]) }], 1, 1)}
                  fill="none"
                  stroke={toolOptions.inkColor}
                  strokeWidth={toolOptions.inkWidth}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            )}

            {editingEl && <TextEditor key={editingEl.id} el={editingEl} />}
          </div>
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
          Double-cliquez pour modifier ce texte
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
