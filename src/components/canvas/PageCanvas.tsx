import { AlertTriangle } from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import { registerPageCanvas, unregisterPageCanvas } from '@/engine/canvasRegistry';
import { getThumbnail, PRIORITY, renderPage, trackCanvas } from '@/engine/render';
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
  /** Appelé quand le rendu de `source` est affiché. */
  onRendered?: (source: PageSourceRef) => void;
}

/**
 * Rendu haute définition d'une page source. Double tampon : l'ancien rendu reste
 * affiché (étiré) pendant le calcul du nouveau, puis il est remplacé d'un coup.
 */
export const PageCanvas = memo(function PageCanvas({ pageId, source, width, height, scale, className, onRendered }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const renderedScale = useRef(0);
  const renderedSource = useRef('');
  const onRenderedRef = useRef(onRendered);
  onRenderedRef.current = onRendered;

  useEffect(() => {
    if (!source) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const target = scale * dpr;
    const sourceKey = `${source.sourceId}:${source.index}`;
    const sameSource = renderedSource.current === sourceKey;
    if (sameSource && Math.abs(renderedScale.current - target) / Math.max(target, 0.001) < 0.04) return;
    let handle: ReturnType<typeof renderPage> | null = null;
    // Zoom : on attend la fin du geste. Changement de source : tout de suite.
    const delay = renderedScale.current && sameSource ? 140 : 0;
    const timer = setTimeout(() => {
      handle = renderPage(source.sourceId, source.index, target, { priority: PRIORITY.visible });
      handle.promise.then(
        (off) => {
          if (!off) return;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (!ctx) return;
          canvas.width = off.width;
          canvas.height = off.height;
          ctx.drawImage(off, 0, 0);
          off.width = 0;
          off.height = 0;
          renderedScale.current = target;
          renderedSource.current = sourceKey;
          registerPageCanvas(pageId, canvas, canvas.width / width);
          trackCanvas(canvas, canvas.width * canvas.height * 4);
          setState('ready');
          onRenderedRef.current?.(source);
        },
        () => setState('error'),
      );
    }, delay);
    return () => {
      clearTimeout(timer);
      handle?.cancel();
    };
  }, [source, scale, pageId, width]);

  useEffect(() => {
    const canvas = canvasRef.current;
    return () => {
      if (canvas) {
        unregisterPageCanvas(pageId, canvas);
        trackCanvas(canvas, 0);
      }
    };
  }, [pageId]);

  if (!source) return <div className={cn('absolute inset-0 bg-white', className)} />;

  return (
    <>
      <canvas
        ref={canvasRef}
        className={cn('absolute inset-0 block bg-white', className)}
        style={{ width: width * scale, height: height * scale }}
      />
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
    const io = new IntersectionObserver((entries) => setVisible(entries.some((e) => e.isIntersecting)), { rootMargin: '400px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!source || !visible) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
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
