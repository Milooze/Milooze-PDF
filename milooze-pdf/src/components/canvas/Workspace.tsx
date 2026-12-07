import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { baseToFinalRect, finalSize } from '@/engine/geometry';
import { useElementSize } from '@/hooks/useElementSize';
import { useIsMobile } from '@/hooks/useMedia';
import { cn } from '@/lib/cn';
import { getPrimarySource, useDoc } from '@/state/documentStore';
import { clampZoom, useUiStore } from '@/state/uiStore';
import { PageView } from './PageView';

export const PT_TO_PX = 96 / 72;
const SPACING = {
  desktop: { padX: 64, padY: 56, gap: 32 },
  // Téléphone : la page occupe presque toute la largeur.
  mobile: { padX: 10, padY: 30, gap: 30 },
};

interface ZoomAnchor {
  pageId: string;
  fx: number;
  fy: number;
  clientX: number;
  clientY: number;
}

/**
 * Espace de travail : pages empilées sur une grille infinie, zoom ancré sous le
 * curseur (Ctrl/⌘ + molette, pincement), panoramique (Espace + glisser, outil Main),
 * virtualisation des pages hors écran.
 */
export function Workspace() {
  const doc = useDoc();
  const scrollRef = useRef<HTMLDivElement>(null);
  const size = useElementSize(scrollRef);
  const zoom = useUiStore((s) => s.zoom);
  const fitMode = useUiStore((s) => s.fitMode);
  const tool = useUiStore((s) => s.tool);
  const spaceHeld = useUiStore((s) => s.spaceHeld);
  const scrollRequest = useUiStore((s) => s.scrollRequest);
  const activePageId = useUiStore((s) => s.activePageId);
  const [viewport, setViewport] = useState({ top: 0, height: 800 });
  const [panning, setPanning] = useState(false);
  const anchor = useRef<ZoomAnchor | null>(null);
  const prevScale = useRef(0);

  const mobile = useIsMobile();
  const { padX: PAD_X, padY: PAD_Y, gap: GAP } = mobile ? SPACING.mobile : SPACING.desktop;
  const scale = zoom * PT_TO_PX;
  const pages = doc?.pages ?? [];
  const fileName = getPrimarySource()?.name ?? '';

  // Ajustement automatique (largeur / page entière).
  useLayoutEffect(() => {
    if (!pages.length || !size.width || fitMode === 'none') return;
    const active = pages.find((p) => p.id === activePageId) ?? pages[0];
    const maxW = Math.max(...pages.map((p) => finalSize(p).w));
    const fitW = (size.width - PAD_X * 2) / (maxW * PT_TO_PX);
    const af = finalSize(active);
    const fitP = Math.min((size.width - PAD_X * 2) / (af.w * PT_TO_PX), (size.height - PAD_Y * 2) / (af.h * PT_TO_PX));
    const z = clampZoom(fitMode === 'width' ? Math.min(fitW, 2) : fitP);
    if (Math.abs(z - zoom) > 0.001) useUiStore.setState({ zoom: z });
  }, [fitMode, size.width, size.height, pages, activePageId, zoom, PAD_X, PAD_Y]);

  // Positions verticales des pages (pour la virtualisation et le défilement).
  const layout = useMemo(() => {
    let y = PAD_Y;
    let maxW = 0;
    const items = pages.map((p) => {
      const f = finalSize(p);
      const w = f.w * scale;
      const h = f.h * scale;
      const item = { id: p.id, top: y, w, h };
      y += h + GAP;
      maxW = Math.max(maxW, w);
      return item;
    });
    return { items, height: y - GAP + PAD_Y, width: maxW + PAD_X * 2 };
  }, [pages, scale, PAD_X, PAD_Y, GAP]);

  const captureAnchor = useCallback((clientX: number, clientY: number) => {
    const el = scrollRef.current;
    if (!el) return;
    const pageEls = el.querySelectorAll<HTMLElement>('[data-page-slot]');
    let best: { id: string; rect: DOMRect; dist: number } | null = null;
    for (const p of pageEls) {
      const r = p.getBoundingClientRect();
      const dx = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
      const dy = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
      const dist = Math.hypot(dx, dy);
      if (!best || dist < best.dist) best = { id: p.dataset.pageSlot!, rect: r, dist };
    }
    if (best) {
      anchor.current = {
        pageId: best.id,
        fx: (clientX - best.rect.left) / best.rect.width,
        fy: (clientY - best.rect.top) / best.rect.height,
        clientX,
        clientY,
      };
    }
  }, []);

  // Zoom demandé ailleurs (barre d'outils, raccourcis, ajustement) : l'ancre est
  // capturée de façon synchrone, avant le nouveau rendu, au centre de la vue.
  useEffect(
    () =>
      useUiStore.subscribe((st, prev) => {
        if (st.zoom === prev.zoom || anchor.current) return;
        const el = scrollRef.current;
        if (!el) return;
        const r = el.getBoundingClientRect();
        // Ajustement automatique : on garde le haut de la vue ; sinon son centre.
        const a = st.zoomAnchor ?? { clientX: r.left + r.width / 2, clientY: st.fitMode !== 'none' ? r.top + 1 : r.top + r.height / 2 };
        captureAnchor(a.clientX, a.clientY);
      }),
    [captureAnchor],
  );

  // Applique l'ancre après le changement d'échelle.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (prevScale.current && prevScale.current !== scale && anchor.current) {
      const a = anchor.current;
      const item = layout.items.find((i) => i.id === a.pageId);
      if (item) {
        const r = el.getBoundingClientRect();
        const left = (Math.max(layout.width, r.width) - item.w) / 2;
        const targetX = left + a.fx * item.w;
        const targetY = item.top + a.fy * item.h;
        el.scrollLeft = targetX - (a.clientX - r.left);
        el.scrollTop = targetY - (a.clientY - r.top);
      }
    }
    prevScale.current = scale;
    anchor.current = null;
  }, [scale, layout]);

  // Ctrl/⌘ + molette (et pincement trackpad) = zoom ancré.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0022));
      const current = useUiStore.getState().zoom;
      const next = clampZoom(current * factor);
      if (next === current) return;
      captureAnchor(e.clientX, e.clientY);
      useUiStore.setState({ zoom: next, fitMode: 'none', zoomAnchor: null });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [captureAnchor]);

  // Pincement à deux doigts (écrans tactiles) = zoom ancré entre les doigts.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let pinch: { dist: number; zoom: number } | null = null;
    let frame = 0;
    const metrics = (t: TouchList) => {
      const [a, b] = [t[0], t[1]];
      return { dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
    };
    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      pinch = { dist: metrics(e.touches).dist, zoom: useUiStore.getState().zoom };
    };
    const onMove = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const m = metrics(e.touches);
      const start = pinch;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const next = clampZoom((start.zoom * m.dist) / Math.max(1, start.dist));
        if (Math.abs(next - useUiStore.getState().zoom) < 0.005) return;
        captureAnchor(m.x, m.y);
        useUiStore.setState({ zoom: next, fitMode: 'none', zoomAnchor: null });
      });
    };
    const onEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) pinch = null;
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onEnd);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
    };
  }, [captureAnchor]);

  // Suivi de la page active au défilement + fenêtre de virtualisation.
  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setViewport({ top: el.scrollTop, height: el.clientHeight });
  }, []);
  useEffect(() => {
    onScroll();
  }, [onScroll, size.height]);

  useEffect(() => {
    if (!layout.items.length) return;
    const mid = viewport.top + viewport.height * 0.4;
    let best = layout.items[0];
    for (const it of layout.items) if (it.top <= mid) best = it;
    const ui = useUiStore.getState();
    if (best.id !== ui.activePageId && !ui.scrollRequest) ui.setActivePage(best.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewport.top]);

  // Défilement vers une page demandée.
  useEffect(() => {
    if (!scrollRequest) return;
    const el = scrollRef.current;
    const item = layout.items.find((i) => i.id === scrollRequest.pageId);
    if (!el || !item) return;
    const page = pages.find((p) => p.id === scrollRequest.pageId);
    if (scrollRequest.rect && page) {
      // Zone précise (résultat de recherche) : centrée si elle n'est pas déjà bien visible.
      const r = baseToFinalRect(scrollRequest.rect, page);
      const slot = el.querySelector<HTMLElement>(`[data-page-slot="${CSS.escape(page.id)}"]`);
      const pageLeft = slot ? slot.offsetLeft - item.w / 2 : (el.scrollWidth - item.w) / 2;
      const top = item.top + r.y * scale;
      const left = pageLeft + r.x * scale;
      const h = r.h * scale;
      const w = r.w * scale;
      const margin = 48;
      const inY = top >= el.scrollTop + margin && top + h <= el.scrollTop + el.clientHeight - margin;
      const inX = left >= el.scrollLeft + margin && left + w <= el.scrollLeft + el.clientWidth - margin;
      if (!inY || !inX) {
        // Sous le panneau de recherche (en haut à droite) : un peu bas et à gauche du centre.
        el.scrollTo({
          top: inY ? el.scrollTop : Math.max(0, top + h / 2 - el.clientHeight * 0.6),
          left: inX ? el.scrollLeft : Math.max(0, left + w / 2 - el.clientWidth * 0.42),
          behavior: 'smooth',
        });
      }
    } else {
      const visible = item.top >= el.scrollTop && item.top + Math.min(item.h, el.clientHeight * 0.6) <= el.scrollTop + el.clientHeight;
      if (!visible) el.scrollTo({ top: Math.max(0, item.top - 24), behavior: 'smooth' });
    }
    const t = setTimeout(() => useUiStore.setState({ scrollRequest: null }), 450);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollRequest]);

  // Panoramique : Espace + glisser, outil Main, ou bouton du milieu.
  const panState = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    // Au doigt, le défilement natif (inertie comprise) remplace le panoramique.
    const canPan = e.pointerType !== 'touch' && (spaceHeld || tool === 'hand' || e.button === 1);
    if (!canPan) {
      if (e.target === e.currentTarget || (e.target as HTMLElement).dataset.workspaceBg !== undefined) {
        useUiStore.getState().selectElements([]);
      }
      return;
    }
    const el = scrollRef.current!;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    panState.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
    setPanning(true);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const st = panState.current;
    if (!st) return;
    const el = scrollRef.current!;
    el.scrollLeft = st.left - (e.clientX - st.x);
    el.scrollTop = st.top - (e.clientY - st.y);
  };
  const endPan = () => {
    panState.current = null;
    setPanning(false);
  };

  const buffer = viewport.height * 1.2;
  const total = pages.length;
  const panMode = spaceHeld || tool === 'hand';

  return (
    <div
      ref={scrollRef}
      onScroll={onScroll}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endPan}
      onPointerCancel={endPan}
      className={cn('mz-scroll mz-workspace-grid relative size-full overflow-auto overscroll-contain outline-none', panMode && (panning ? 'cursor-grabbing' : 'cursor-grab'))}
      style={{ touchAction: 'pan-x pan-y' }}
      tabIndex={-1}
    >
      <div data-workspace-bg className="relative mx-auto" style={{ height: layout.height, width: layout.width, minWidth: '100%' }}>
        {pages.map((p, i) => {
          const item = layout.items[i];
          const near = item.top + item.h >= viewport.top - buffer && item.top <= viewport.top + viewport.height + buffer;
          return (
            <div
              key={p.id}
              data-page-slot={p.id}
              className={cn('absolute left-1/2 -translate-x-1/2', panMode && 'pointer-events-none')}
              style={{ top: item.top, width: item.w, height: item.h }}
            >
              <div className="pointer-events-none absolute -top-6 left-0 flex w-full items-center justify-between text-[11px] font-medium text-fg-subtle select-none">
                <span>
                  Page {i + 1}
                  {p.label ? ` · ${p.label}` : ''}
                </span>
                {p.status !== 'draft' && (
                  <span className={p.status === 'approved' ? 'text-success' : 'text-warning'}>{p.status === 'approved' ? 'Approuvée' : 'À réviser'}</span>
                )}
              </div>
              {near ? (
                <PageView
                  page={p}
                  pageIndex={i}
                  total={total}
                  scale={scale}
                  branding={doc!.branding}
                  docMeta={doc!}
                  fileName={fileName}
                />
              ) : (
                <div className="mz-page-shadow size-full bg-white" />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
