import { AnimatePresence, motion } from 'framer-motion';
import { ArrowRight, FileMinus2, FilePlus2, FileUp, GitCompareArrows, Loader2, MoveVertical, RefreshCw, X } from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Button, IconButton } from '@/components/ui/Button';
import { Segmented, Switch } from '@/components/ui/Field';
import { EmptyHint } from '@/components/ui/Section';
import { diffTokens, mapPages, mergeBoxes, pixelDiff, type DiffRow, type TextDiffResult } from '@/diff/engine';
import { currentTokens, originalTokens } from '@/diff/model';
import { baseToFinalRect, finalSize, hasCrop } from '@/engine/geometry';
import { destroyPdf, openWithPdfjs, registerPdf, releasePdf } from '@/engine/pdfjs';
import { renderPage } from '@/engine/render';
import { extractPageText } from '@/engine/text';
import { DEFAULT_EXPORT_SETTINGS } from '@/export/presets';
import { useElementSize } from '@/hooks/useElementSize';
import { useIsMobile } from '@/hooks/useMedia';
import { cn } from '@/lib/cn';
import { getPrimarySource, useDoc, useDocStore } from '@/state/documentStore';
import type { PageModel, Rect } from '@/state/types';
import { compareWithRevision } from '@/state/revisionStore';
import { useUiStore } from '@/state/uiStore';

type Mode = 'text' | 'pixel' | 'both';

interface RowDiff {
  text: TextDiffResult | null;
}

const REFINED_PREFIX = 'diff:refined:';

/** Rend une page de n'importe quel document enregistré, à une échelle donnée, quand elle devient visible. */
const DiffCanvas = memo(function DiffCanvas({
  sourceId,
  index,
  scale,
  width,
  height,
  onRendered,
}: {
  sourceId: string;
  index: number;
  scale: number;
  width: number;
  height: number;
  onRendered?: (c: HTMLCanvasElement) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => setVisible(e.some((x) => x.isIntersecting)), { rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const h = renderPage(sourceId, index, scale * dpr);
    h.promise.then(
      (off) => {
        const c = ref.current;
        if (!off || !c) return;
        c.width = off.width;
        c.height = off.height;
        c.getContext('2d', { willReadFrequently: true })!.drawImage(off, 0, 0);
        setReady(true);
        onRendered?.(c);
      },
      () => undefined,
    );
    return () => h.cancel();
  }, [sourceId, index, scale, visible, onRendered]);
  return (
    <div ref={wrap} className="absolute inset-0">
      <canvas ref={ref} className="absolute inset-0 bg-white" style={{ width, height }} />
      {!ready && <div className="mz-skeleton absolute inset-0 rounded-none" />}
    </div>
  );
});

function Boxes({ rects, color, scale, dashed }: { rects: Rect[]; color: string; scale: number; dashed?: boolean }) {
  return (
    <>
      {rects.map((r, i) => (
        <div
          key={i}
          className="pointer-events-none absolute rounded-[2px]"
          style={{
            left: r.x * scale - 1,
            top: r.y * scale - 1,
            width: r.w * scale + 2,
            height: r.h * scale + 2,
            background: dashed ? 'transparent' : `color-mix(in srgb, ${color} 28%, transparent)`,
            outline: `1.5px ${dashed ? 'dashed' : 'solid'} ${color}`,
            mixBlendMode: dashed ? undefined : 'multiply',
          }}
        />
      ))}
    </>
  );
}

const KIND_BADGE: Record<DiffRow['kind'], { label: string; cls: string; icon: React.ReactNode } | null> = {
  kept: null,
  moved: { label: 'Déplacée', cls: 'bg-warning/15 text-warning', icon: <MoveVertical className="size-3" /> },
  inserted: { label: 'Insérée', cls: 'bg-success/15 text-success', icon: <FilePlus2 className="size-3" /> },
  deleted: { label: 'Supprimée', cls: 'bg-danger/15 text-danger', icon: <FileMinus2 className="size-3" /> },
};

const RowView = memo(function RowView({
  row,
  diff,
  refinedId,
  primaryId,
  paneWidth,
  mode,
  originalSize,
  pane = 'both',
}: {
  row: DiffRow;
  diff: RowDiff | undefined;
  refinedId: string | null;
  primaryId: string;
  paneWidth: number;
  mode: Mode;
  originalSize: { w: number; h: number } | null;
  /** Une seule colonne (téléphone) ou les deux côte à côte. */
  pane?: 'both' | 'original' | 'refined';
}) {
  const page = row.page;
  const final = page ? finalSize(page) : null;
  const maxW = Math.max(originalSize?.w ?? 0, final?.w ?? 0, 1);
  const scale = paneWidth / maxW;
  const leftCanvas = useRef<HTMLCanvasElement | null>(null);
  const rightCanvas = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const [pixelRatio, setPixelRatio] = useState<number | null>(null);
  const sameGeometry = !!page && !!originalSize && page.rotation === 0 && !hasCrop(page.crop) && Math.abs(page.width - originalSize.w) < 0.5 && Math.abs(page.height - originalSize.h) < 0.5;
  const showPixels = mode !== 'text' && sameGeometry;
  const showText = mode !== 'pixel';

  const computePixels = () => {
    const a = leftCanvas.current;
    const b = rightCanvas.current;
    const o = overlayRef.current;
    if (!a || !b || !o || !showPixels) return;
    if (Math.abs(a.width - b.width) > 2 || Math.abs(a.height - b.height) > 2) return;
    const w = Math.min(a.width, b.width);
    const h = Math.min(a.height, b.height);
    const da = a.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, w, h);
    const db = b.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, w, h);
    const res = pixelDiff(da, db);
    o.width = w;
    o.height = h;
    o.getContext('2d')!.putImageData(res.overlay, 0, 0);
    setPixelRatio(res.changedRatio);
  };

  const onLeft = useRef((c: HTMLCanvasElement) => {
    leftCanvas.current = c;
    computePixels();
  });
  const onRight = useRef((c: HTMLCanvasElement) => {
    rightCanvas.current = c;
    computePixels();
  });
  onLeft.current = (c) => {
    leftCanvas.current = c;
    computePixels();
  };
  onRight.current = (c) => {
    rightCanvas.current = c;
    computePixels();
  };
  const stableLeft = useMemo(() => (c: HTMLCanvasElement) => onLeft.current(c), []);
  const stableRight = useMemo(() => (c: HTMLCanvasElement) => onRight.current(c), []);

  useEffect(() => {
    if (showPixels) computePixels();
    else setPixelRatio(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showPixels]);

  const text = diff?.text;
  const removed = text ? mergeBoxes(text.removed.map((t) => t.rect)) : [];
  const shiftedBefore = text ? mergeBoxes(text.shifted.map(([b]) => b.rect)) : [];
  const added = text && page ? mergeBoxes(text.added.map((t) => baseToFinalRect(t.rect, page))) : [];
  const shiftedAfter = text && page ? mergeBoxes(text.shifted.map(([, a]) => baseToFinalRect(a.rect, page))) : [];
  const badge = KIND_BADGE[row.kind];
  const changes = (text?.addedText.length ?? 0) + (text?.removedText.length ?? 0);

  return (
    <div id={`diff-row-${row.key}`} className={cn('grid gap-6', pane === 'both' ? 'grid-cols-2' : 'grid-cols-1')}>
      <div className={cn(pane === 'refined' && 'hidden')}>
        <div className="mb-2 flex h-5 items-center gap-2 text-[11.5px] text-fg-muted">
          <span className="font-medium text-fg">{row.originalIndex !== null ? `Original · page ${row.originalIndex + 1}` : 'Absente de l’original'}</span>
          {text && text.removedText.length > 0 && <span className="rounded bg-danger/15 px-1.5 text-[10.5px] font-semibold text-danger">−{text.removedText.length} mot{text.removedText.length > 1 ? 's' : ''}</span>}
        </div>
        {row.originalIndex !== null && originalSize ? (
          <div className="mz-page-shadow relative overflow-hidden bg-white" style={{ width: originalSize.w * scale, height: originalSize.h * scale }}>
            <DiffCanvas sourceId={primaryId} index={row.originalIndex} scale={scale} width={originalSize.w * scale} height={originalSize.h * scale} onRendered={stableLeft} />
            {showText && <Boxes rects={removed} color="#F43F5E" scale={scale} />}
            {showText && <Boxes rects={shiftedBefore} color="#F59E0B" scale={scale} dashed />}
            {row.kind === 'deleted' && <div className="absolute inset-0 bg-danger/10 ring-2 ring-danger ring-inset" />}
          </div>
        ) : (
          <div className="flex items-center justify-center rounded-md border-2 border-dashed border-line text-[12px] text-fg-subtle" style={{ width: paneWidth, height: (final?.h ?? 200) * scale }}>
            Page ajoutée lors de la relecture
          </div>
        )}
      </div>
      <div className={cn(pane === 'original' && 'hidden')}>
        <div className="mb-2 flex h-5 items-center gap-2 text-[11.5px] text-fg-muted">
          <span className="font-medium text-fg">{row.currentIndex !== null ? `Raffinée · page ${row.currentIndex + 1}` : 'Retirée de la version raffinée'}</span>
          {badge && (
            <span className={cn('flex items-center gap-1 rounded px-1.5 text-[10.5px] font-semibold', badge.cls)}>
              {badge.icon}
              {badge.label}
              {row.kind === 'moved' && row.originalIndex !== null && row.currentIndex !== null ? ` ${row.originalIndex + 1} → ${row.currentIndex + 1}` : ''}
            </span>
          )}
          {text && text.addedText.length > 0 && <span className="rounded bg-success/15 px-1.5 text-[10.5px] font-semibold text-success">+{text.addedText.length} mot{text.addedText.length > 1 ? 's' : ''}</span>}
          {text && text.shifted.length > 0 && <span className="rounded bg-warning/15 px-1.5 text-[10.5px] font-semibold text-warning">{text.shifted.length} décalé{text.shifted.length > 1 ? 's' : ''}</span>}
          {pixelRatio !== null && <span className="ml-auto text-[10.5px] tabular-nums">{(pixelRatio * 100).toFixed(2).replace('.', ',')} % de pixels modifiés</span>}
          {!sameGeometry && page && row.originalIndex !== null && mode !== 'text' && <span className="ml-auto text-[10.5px] text-fg-subtle">Géométrie modifiée : diff pixel indisponible</span>}
        </div>
        {page && final && row.currentIndex !== null ? (
          <div className="mz-page-shadow relative overflow-hidden bg-white" style={{ width: final.w * scale, height: final.h * scale }}>
            {refinedId ? (
              <DiffCanvas key={refinedId} sourceId={refinedId} index={row.currentIndex} scale={scale} width={final.w * scale} height={final.h * scale} onRendered={stableRight} />
            ) : (
              <div className="mz-skeleton absolute inset-0 rounded-none" />
            )}
            {showPixels && <canvas ref={overlayRef} className="pointer-events-none absolute inset-0" style={{ width: final.w * scale, height: final.h * scale }} />}
            {showText && <Boxes rects={added} color="#10B981" scale={scale} />}
            {showText && <Boxes rects={shiftedAfter} color="#F59E0B" scale={scale} dashed />}
            {row.kind === 'inserted' && <div className="pointer-events-none absolute inset-0 ring-2 ring-success ring-inset" />}
          </div>
        ) : (
          <div className="flex items-center justify-center rounded-md border-2 border-dashed border-danger/40 bg-danger/5 text-[12px] text-danger" style={{ width: paneWidth, height: (originalSize?.h ?? 200) * scale }}>
            Page supprimée
          </div>
        )}
        {changes === 0 && row.kind === 'kept' && text && <p className="mt-1.5 text-[11px] text-fg-subtle">Aucune modification du texte.</p>}
      </div>
    </div>
  );
});

function ChangeLog({ rows, diffs }: { rows: DiffRow[]; diffs: Map<string, RowDiff> }) {
  const items = rows.filter((r) => r.kind !== 'kept' || (diffs.get(r.key)?.text?.changes.length ?? 0) > 0 || (diffs.get(r.key)?.text?.shifted.length ?? 0) > 0);
  if (!items.length) return <EmptyHint icon={<GitCompareArrows className="size-5" />} title="Aucune différence">La version raffinée est identique à l’original importé.</EmptyHint>;
  return (
    <div className="space-y-3 p-3">
      {items.map((r) => {
        const t = diffs.get(r.key)?.text;
        const badge = KIND_BADGE[r.kind];
        return (
          <button
            key={r.key}
            type="button"
            onClick={() => document.getElementById(`diff-row-${r.key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
            className="w-full rounded-lg border border-line bg-subtle p-2.5 text-left transition-colors hover:border-line-strong"
          >
            <div className="flex items-center gap-2 text-[12px] font-medium text-fg">
              Page {(r.currentIndex ?? r.originalIndex ?? 0) + 1}
              {badge && <span className={cn('rounded px-1.5 text-[10.5px] font-semibold', badge.cls)}>{badge.label}</span>}
              {t && t.shifted.length > 0 && <span className="rounded bg-warning/15 px-1.5 text-[10.5px] font-semibold text-warning">mise en page</span>}
            </div>
            {t?.changes.slice(0, 6).map((c, i) => (
              <p key={i} className="mt-1.5 text-[11.5px] leading-snug">
                {c.before && <del className="rounded-[2px] bg-danger/15 text-danger/90">{c.before.length > 90 ? `${c.before.slice(0, 90)}…` : c.before}</del>}
                {c.before && c.after && <ArrowRight className="mx-1 inline size-3 text-fg-subtle" />}
                {c.after && <ins className="rounded-[2px] bg-success/20 text-success no-underline">{c.after.length > 90 ? `${c.after.slice(0, 90)}…` : c.after}</ins>}
              </p>
            ))}
            {t && t.changes.length > 6 && <p className="mt-1 text-[11px] text-fg-subtle">+ {t.changes.length - 6} autre(s) modification(s)</p>}
          </button>
        );
      })}
    </div>
  );
}

/** Comparaison côte à côte : PDF brut importé ↔ version raffinée (rendu réel de l'export). */
export function DiffView() {
  const doc = useDoc();
  const sources = useDocStore((s) => s.sources);
  const primaryId = useDocStore((s) => s.primarySourceId);
  const revision = useDocStore((s) => s.revision);
  const setDiffOpen = useUiStore((s) => s.setDiffOpen);
  const [mode, setMode] = useState<Mode>('both');
  const mobile = useIsMobile();
  const [mobilePane, setMobilePane] = useState<'original' | 'refined'>('refined');
  const pane = mobile ? mobilePane : 'both';
  const [withAnnotations, setWithAnnotations] = useState(false);
  const [refinedId, setRefinedId] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<Map<string, RowDiff>>(new Map());
  const bodyRef = useRef<HTMLDivElement>(null);
  const size = useElementSize(bodyRef);
  const counter = useRef(0);
  const refinedRef = useRef<string | null>(null);
  const [retry, setRetry] = useState(0);
  const primary = primaryId ? sources[primaryId] : null;

  const rows = useMemo(() => (doc && primary ? mapPages(doc.pages, primary.id, primary.pageCount) : []), [doc, primary]);

  // Génère le PDF raffiné (même moteur que l'export) après chaque modification.
  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setSyncing(true);
      setError(null);
      try {
        const { composePdf } = await import('@/export/compose');
        const res = await composePdf(doc, sources, {
          settings: {
            ...DEFAULT_EXPORT_SETTINGS,
            includeComments: withAnnotations,
            includeMarkup: withAnnotations,
            includeStamps: withAnnotations,
          },
          fileName: getPrimarySource()?.name ?? '',
          preview: true,
        });
        if (cancelled) return;
        const { doc: pdf } = await openWithPdfjs(res.bytes, { fileName: 'version-raffinee.pdf' });
        if (cancelled) {
          await destroyPdf(pdf);
          return;
        }
        const id = `${REFINED_PREFIX}${++counter.current}`;
        registerPdf(id, pdf, res.bytes, undefined, { derived: true });
        const prev = refinedRef.current;
        refinedRef.current = id;
        setRefinedId(id);
        if (prev) setTimeout(() => void releasePdf(prev), 2000);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setSyncing(false);
      }
    }, refinedId ? 600 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision, withAnnotations, retry]);

  useEffect(
    () => () => {
      if (refinedRef.current) void releasePdf(refinedRef.current);
      refinedRef.current = null;
    },
    [],
  );

  // Diff texte de chaque ligne.
  useEffect(() => {
    if (!doc || !primary) return;
    let alive = true;
    void (async () => {
      const next = new Map<string, RowDiff>();
      for (const row of rows) {
        const orig = row.originalIndex !== null ? await extractPageText(primary.id, row.originalIndex).catch(() => null) : null;
        let currentText = null;
        if (row.page?.source) currentText = await extractPageText(row.page.source.sourceId, row.page.source.index).catch(() => null);
        const before = row.originalIndex !== null ? originalTokens(orig) : [];
        const after = row.page ? currentTokens(row.page as PageModel, currentText) : [];
        next.set(row.key, { text: diffTokens(before, after) });
      }
      if (alive) setDiffs(next);
    })();
    return () => {
      alive = false;
    };
  }, [rows, doc, primary]);

  if (!doc || !primary) return null;
  const paneWidth = mobile ? Math.max(160, size.width - 24) : Math.max(160, Math.min(560, (size.width - 48 - 24) / 2));
  const totals = [...diffs.values()].reduce(
    (acc, d) => ({ added: acc.added + (d.text?.addedText.length ?? 0), removed: acc.removed + (d.text?.removedText.length ?? 0), shifted: acc.shifted + (d.text?.shifted.length ?? 0) }),
    { added: 0, removed: 0, shifted: 0 },
  );
  const structural = rows.filter((r) => r.kind !== 'kept').length;

  return (
    <div className="flex size-full flex-col">
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-panel/70 px-3 py-1.5 sm:px-4">
        <GitCompareArrows className="size-4 text-accent-fg" />
        <span className="text-[13px] font-semibold text-fg">{mobile ? 'Comparaison' : 'Original IA ↔ version raffinée'}</span>
        <div className="flex items-center gap-2 text-[11.5px]">
          <span className="rounded bg-success/15 px-1.5 py-0.5 font-semibold text-success">+{totals.added}</span>
          <span className="rounded bg-danger/15 px-1.5 py-0.5 font-semibold text-danger">−{totals.removed}</span>
          <span className="rounded bg-warning/15 px-1.5 py-0.5 font-semibold text-warning">{totals.shifted} décalés</span>
          {structural > 0 && <span className="text-fg-muted">{structural} page(s) restructurée(s)</span>}
        </div>
        <AnimatePresence>
          {syncing && (
            <motion.span initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="flex items-center gap-1.5 text-[11.5px] text-fg-muted">
              <Loader2 className="size-3 animate-spin" /> Recalcul du rendu…
            </motion.span>
          )}
        </AnimatePresence>
        {error && (
          <span className="flex items-center gap-1.5 text-[11.5px] text-danger">
            Rendu impossible : {error}
            <Button size="xs" variant="ghost" icon={<RefreshCw className="size-3" />} onClick={() => setRetry((n) => n + 1)}>
              Réessayer
            </Button>
          </span>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2 sm:gap-3">
          {mobile && (
            <Segmented
              value={mobilePane}
              onChange={setMobilePane}
              className="w-[180px]"
              options={[
                { value: 'original' as const, label: 'Original' },
                { value: 'refined' as const, label: 'Raffinée' },
              ]}
            />
          )}
          {!mobile && (
            <Button size="sm" variant="ghost" icon={<FileUp className="size-3.5" />} onClick={() => void compareWithRevision()}>
              Comparer avec une autre révision…
            </Button>
          )}
          {!mobile && <Switch checked={withAnnotations} onCheckedChange={setWithAnnotations} label="Annotations" />}
          <Segmented
            value={mode}
            onChange={setMode}
            className={mobile ? 'w-[170px]' : 'w-[210px]'}
            options={[
              { value: 'text', label: 'Texte' },
              { value: 'pixel', label: 'Pixels' },
              { value: 'both', label: 'Les deux' },
            ]}
          />
          <IconButton label="Fermer la comparaison" shortcut="Shift+C" onClick={() => setDiffOpen(false)}>
            <X className="size-4" />
          </IconButton>
        </div>
      </div>
      <div className="flex min-h-0 flex-1">
        <div ref={bodyRef} className="mz-scroll mz-workspace-grid min-w-0 flex-1 overflow-y-auto px-3 py-4 sm:px-6 sm:py-6">
          <div className="mx-auto mb-4 flex w-fit flex-wrap items-center justify-center gap-x-4 gap-y-1 rounded-2xl sm:rounded-full border border-line bg-panel/80 px-4 py-1.5 text-[11.5px] text-fg-muted">
            <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-success" /> Ajout</span>
            <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-danger" /> Suppression</span>
            <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm border border-dashed border-warning" /> Décalage de mise en page</span>
          </div>
          <div className="mx-auto flex w-fit flex-col gap-10">
            {rows.map((row) => (
              <RowView
                key={row.key}
                row={row}
                diff={diffs.get(row.key)}
                refinedId={refinedId}
                primaryId={primary.id}
                paneWidth={paneWidth}
                mode={mode}
                pane={pane}
                originalSize={row.originalIndex !== null ? { w: primary.pages[row.originalIndex].width, h: primary.pages[row.originalIndex].height } : null}
              />
            ))}
          </div>
        </div>
        <aside className="mz-scroll hidden w-[300px] shrink-0 overflow-y-auto border-l border-line bg-panel xl:block">
          <div className="sticky top-0 z-10 border-b border-line bg-panel px-3 py-2.5 text-[12px] font-semibold text-fg">Journal des modifications</div>
          <ChangeLog rows={rows} diffs={diffs} />
        </aside>
      </div>
    </div>
  );
}
