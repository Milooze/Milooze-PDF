import { AlertTriangle } from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import { registerPageCanvas, unregisterPageCanvas } from '@/engine/canvasRegistry';
import { clampScale, displayDpr, getThumbnail, peekPageRender, peekThumbnail, PRIORITY, renderPage, storePageRender, trackCanvas, type PageLease } from '@/engine/render';
import { cn } from '@/lib/cn';
import type { PageSourceRef } from '@/state/types';

interface Props {
  pageId: string;
  source: PageSourceRef | null;
  /** Taille de l'espace de base, en points. */
  width: number;
  height: number;
  /** Pixels CSS par point. */
  scale: number;
  className?: string;
  /** Tuile de détail autorisée (page non pivotée). */
  detail?: boolean;
  /** Appelé quand le rendu de `source` est affiché. */
  onRendered?: (source: PageSourceRef) => void;
}

const close = (a: number, b: number) => Math.abs(a - b) / Math.max(b, 0.001) < 0.04;
/** Plafond de la tuile de détail : la zone visible d'un écran QHD+. */
const MAX_TILE_PIXELS = 9_000_000;

/**
 * Rendu haute définition d'une page source.
 * - Réaffichage immédiat depuis le cache des rendus (retour sur une page) ;
 *   sinon aperçu flou tiré de la vignette pendant le rendu net.
 * - Double tampon : l'image affichée n'est remplacée qu'une fois le nouveau
 *   rendu terminé (zoom, page réécrite par l'édition native).
 * - Tuile de détail : quand la page entière dépasserait le plafond de pixels
 *   (fort zoom sur écran haute densité), la zone visible est rendue à pleine
 *   résolution par-dessus.
 */
export const PageCanvas = memo(function PageCanvas({ pageId, source, width, height, scale, className, detail = true, onRendered }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const tileRef = useRef<HTMLCanvasElement | null>(null);
  const shown = useRef<{ key: string; scale: number; lease: PageLease | null; canvas: HTMLCanvasElement } | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const onRenderedRef = useRef(onRendered);
  onRenderedRef.current = onRendered;
  /** Page réellement à l'écran depuis au moins 150 ms (pas seulement traversée). */
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const io = new IntersectionObserver((entries) => {
      const on = entries.some((e) => e.isIntersecting);
      if (timer) clearTimeout(timer);
      if (on) timer = setTimeout(() => setSettled(true), 150);
      else setSettled(false);
    });
    io.observe(host);
    return () => {
      if (timer) clearTimeout(timer);
      io.disconnect();
    };
  }, [source]);

  /** Place un canvas dans l'hôte (étiré à la taille de la page). */
  const display = (canvas: HTMLCanvasElement, key: string, renderScale: number, lease: PageLease | null) => {
    const host = hostRef.current;
    if (!host) {
      lease?.release();
      return;
    }
    canvas.className = 'absolute inset-0 block size-full bg-white';
    if (shown.current?.canvas !== canvas) {
      const prev = shown.current;
      host.replaceChildren(canvas, ...(tileRef.current ? [tileRef.current] : []));
      prev?.lease?.release();
      if (prev) unregisterPageCanvas(pageId, prev.canvas);
    } else lease?.release();
    shown.current = { key, scale: renderScale, lease: shown.current?.canvas === canvas ? shown.current.lease : lease, canvas };
    registerPageCanvas(pageId, canvas, canvas.width / width);
  };

  useEffect(() => {
    if (!source) return;
    const dpr = displayDpr();
    const target = scale * dpr;
    const key = `${source.sourceId}:${source.index}`;
    const cur = shown.current;
    if (cur && cur.key === key && close(cur.scale, target)) return;
    // Page déjà rendue (retour sur la page, autre zoom) : affichée tout de suite.
    if (!cur || cur.key !== key) {
      const cached = peekPageRender(source.sourceId, source.index);
      if (cached) {
        display(cached.canvas, key, cached.scale, cached);
        if (close(cached.scale, target)) {
          setState('ready');
          onRenderedRef.current?.(source);
          return;
        }
        setState('ready');
      } else {
        const thumb = peekThumbnail(source.sourceId, source.index);
        if (thumb) {
          const copy = document.createElement('canvas');
          copy.width = thumb.width;
          copy.height = thumb.height;
          copy.getContext('2d')?.drawImage(thumb, 0, 0);
          display(copy, `${key}#thumb`, copy.width / width, null);
          setState('ready');
        }
      }
    }
    // Rendu net seulement pour une page posée à l'écran : pendant un
    // défilement rapide, l'aperçu (cache, vignette) suffit.
    if (!settled) return;
    let handle: ReturnType<typeof renderPage> | null = null;
    // Zoom : on attend la fin du geste. Nouvelle page : tout de suite.
    const delay = cur && cur.key === key ? 140 : 0;
    const timer = setTimeout(() => {
      handle = renderPage(source.sourceId, source.index, target, { priority: PRIORITY.visible });
      handle.promise.then(
        (off) => {
          if (!off) return;
          const lease = storePageRender(source.sourceId, source.index, off.width / width, off);
          display(off, key, target, lease);
          setState('ready');
          onRenderedRef.current?.(source);
        },
        () => setState((s) => (s === 'ready' ? s : 'error')),
      );
    }, delay);
    return () => {
      clearTimeout(timer);
      handle?.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, scale, pageId, width, settled]);

  // Tuile de détail : zone visible à pleine résolution quand la page est plafonnée.
  useEffect(() => {
    if (!source || !detail || !settled) return;
    const dpr = displayDpr();
    const target = scale * dpr;
    const clamped = clampScale(width, height, target) < target * 0.9;
    const removeTile = () => {
      if (tileRef.current) {
        trackCanvas(tileRef.current, 0);
        tileRef.current.width = 0;
        tileRef.current.remove();
        tileRef.current = null;
      }
    };
    if (!clamped) {
      removeTile();
      return;
    }
    let handle: ReturnType<typeof renderPage> | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const update = () => {
      const host = hostRef.current;
      if (!host) return;
      const r = host.getBoundingClientRect();
      const vx0 = Math.max(r.left, 0);
      const vy0 = Math.max(r.top, 0);
      const vx1 = Math.min(r.right, window.innerWidth);
      const vy1 = Math.min(r.bottom, window.innerHeight);
      if (vx1 <= vx0 || vy1 <= vy0) return;
      let region = { x: (vx0 - r.left) * dpr, y: (vy0 - r.top) * dpr, w: (vx1 - vx0) * dpr, h: (vy1 - vy0) * dpr };
      const k = Math.min(1, Math.sqrt(MAX_TILE_PIXELS / (region.w * region.h)));
      if (k < 1) region = { x: region.x, y: region.y, w: region.w * k, h: region.h * k };
      handle?.cancel();
      handle = renderPage(source.sourceId, source.index, target, { priority: PRIORITY.visible, region });
      const css = { left: region.x / dpr, top: region.y / dpr, w: region.w / dpr, h: region.h / dpr };
      handle.promise.then(
        (tile) => {
          if (!tile || !hostRef.current) return;
          removeTile();
          tile.className = 'pointer-events-none absolute block';
          Object.assign(tile.style, { left: `${css.left}px`, top: `${css.top}px`, width: `${css.w}px`, height: `${css.h}px` });
          hostRef.current.appendChild(tile);
          tileRef.current = tile;
          trackCanvas(tile, tile.width * tile.height * 4);
        },
        () => undefined,
      );
    };
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(update, 220);
    };
    schedule();
    window.addEventListener('scroll', schedule, { capture: true, passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      if (timer) clearTimeout(timer);
      handle?.cancel();
      window.removeEventListener('scroll', schedule, { capture: true });
      window.removeEventListener('resize', schedule);
      removeTile();
    };
  }, [source, scale, width, height, detail, settled]);

  useEffect(
    () => () => {
      const cur = shown.current;
      if (cur) {
        unregisterPageCanvas(pageId, cur.canvas);
        cur.lease?.release();
        cur.canvas.remove();
        shown.current = null;
      }
    },
    [pageId],
  );

  if (!source) return <div className={cn('absolute inset-0 bg-white', className)} />;

  return (
    <>
      <div ref={hostRef} className={cn('absolute inset-0 overflow-hidden bg-white', className)} style={{ width: width * scale, height: height * scale }} />
      {state === 'loading' && <div className="mz-skeleton absolute inset-0 rounded-none" />}
      {state === 'error' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-white text-center text-slate-500">
          <AlertTriangle className="size-6 text-amber-500" />
          <p className="max-w-[70%] text-sm">Le rendu de cette page a échoué (contenu endommagé).</p>
        </div>
      )}
    </>
  );
});

/** Vignette mise en cache (navigateur de pages, grille). */
export const ThumbCanvas = memo(function ThumbCanvas({
  source,
  width,
  height,
  displayWidth,
  onRendered,
}: {
  source: PageSourceRef | null;
  width: number;
  height: number;
  displayWidth: number;
  onRendered?: (source: PageSourceRef) => void;
}) {
  const onRenderedRef = useRef(onRendered);
  onRenderedRef.current = onRendered;
  const ref = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  const [visible, setVisible] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    // Une vignette n'est demandée qu'après 120 ms à l'écran : un défilement
    // rapide ne lance aucun rendu pour les pages qui ne font que passer.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const io = new IntersectionObserver(
      (entries) => {
        const on = entries.some((e) => e.isIntersecting);
        if (timer) clearTimeout(timer);
        if (on) timer = setTimeout(() => setVisible(true), 120);
        else setVisible(false);
      },
      { rootMargin: '300px 0px' },
    );
    io.observe(el);
    return () => {
      if (timer) clearTimeout(timer);
      io.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!source || !visible) return;
    const dpr = Math.min(displayDpr(), 3);
    const t = getThumbnail(source.sourceId, source.index, width, displayWidth * dpr, PRIORITY.thumbnail);
    let alive = true;
    const draw = (c: HTMLCanvasElement | null) => {
      const target = ref.current;
      if (!c || !target || !alive) return;
      target.width = c.width;
      target.height = c.height;
      target.getContext('2d')?.drawImage(c, 0, 0);
      setReady(true);
      onRenderedRef.current?.(source);
    };
    if (t.cached) draw(t.cached);
    else t.promise.then(draw, () => undefined);
    return () => {
      alive = false;
      // Sortie de l'écran avant le rendu : la demande est abandonnée.
      t.cancel();
    };
  }, [source, visible, width, displayWidth]);

  return (
    <div ref={wrapRef} className="absolute inset-0">
      {source ? (
        <>
          <canvas ref={ref} className="absolute inset-0 size-full bg-white" style={{ aspectRatio: `${width} / ${height}` }} />
          {!ready && <div className="mz-skeleton absolute inset-0 rounded-none" />}
        </>
      ) : (
        <div className="absolute inset-0 bg-white" />
      )}
    </div>
  );
});
