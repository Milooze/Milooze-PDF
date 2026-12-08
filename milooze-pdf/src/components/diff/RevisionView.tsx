import { AnimatePresence, motion } from 'framer-motion';
import { ArrowLeftRight, ArrowRight, Check, ChevronLeft, ChevronRight, Cloud, FileSearch, FileUp, GitCompareArrows, Loader2, Minus, Plus, Scan, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, IconButton } from '@/components/ui/Button';
import { Segmented, Switch } from '@/components/ui/Field';
import { diffTokens, type TextChange } from '@/diff/engine';
import { originalTokens } from '@/diff/model';
import { findOffset, inkOf, matchPages, mergeTextChanges, overlayRevisions, pageSignature, type ChangeZone, type Offset } from '@/diff/revisions';
import { unionRects } from '@/engine/geometry';
import { PRIORITY, renderPage } from '@/engine/render';
import { extractPageText } from '@/engine/text';
import { useElementSize } from '@/hooks/useElementSize';
import { useIsMobile } from '@/hooks/useMedia';
import { cn } from '@/lib/cn';
import { uid } from '@/lib/id';
import { apply, findPage } from '@/state/commands';
import { useDoc, useDocStore } from '@/state/documentStore';
import { closeRevision, compareWithRevision, swapRevisions, useRevision } from '@/state/revisionStore';
import { authorName } from '@/state/settingsStore';
import { toast } from '@/state/toastStore';
import type { Rect, ShapeElement } from '@/state/types';
import { useUiStore } from '@/state/uiStore';

type Mode = 'overlay' | 'curtain' | 'side';

/** Une page d'une des deux révisions. */
interface Side {
  sourceId: string;
  index: number;
  /** Taille en points (rotation du PDF comprise). */
  width: number;
  height: number;
  /** Numéro affiché (page du fichier). */
  number: number;
}

interface Row {
  key: string;
  old: Side | null;
  new: Side | null;
  /** Page du document ouvert correspondante (pour y poser des nuages). */
  docPageId: string | null;
}

interface Analysis {
  width: number;
  height: number;
  oldCanvas: HTMLCanvasElement;
  newCanvas: HTMLCanvasElement;
  overlay: HTMLCanvasElement;
  offset: Offset;
  kOld: number;
  kNew: number;
  zones: ChangeZone[];
  text: (TextChange & { anchor: Rect | null })[];
}

interface Summary {
  zones: number;
  text: number;
}

const ZONE_COLORS: Record<ChangeZone['kind'], string> = { added: '#059669', removed: '#E11D48', modified: '#D97706' };
const ZONE_LABELS: Record<ChangeZone['kind'], string> = { added: 'Ajout', removed: 'Suppression', modified: 'Modification' };

const yieldFrame = () => new Promise<void>((r) => setTimeout(r, 0));

async function renderSide(side: Side, scale: number, priority: number): Promise<HTMLCanvasElement> {
  const canvas = await renderPage(side.sourceId, side.index, scale, { priority }).promise;
  if (!canvas) throw new Error('Rendu annulé');
  return canvas;
}

function pixels(c: HTMLCanvasElement): ImageData {
  return c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height);
}

/** Rendu, recalage, superposition et diff du texte d'une paire de pages. */
async function analyze(old: Side, neu: Side, targetPixels: number, align: boolean, priority: number): Promise<Analysis> {
  const width = Math.round(Math.sqrt((targetPixels * old.width) / old.height));
  const [oldCanvas, newCanvas] = await Promise.all([renderSide(old, width / old.width, priority), renderSide(neu, width / neu.width, priority)]);
  await yieldFrame();
  const a = pixels(oldCanvas);
  const b = pixels(newCanvas);
  const oldInk = inkOf(a);
  const newInk = inkOf(b);
  await yieldFrame();
  const offset = align ? findOffset({ ink: oldInk, w: a.width, h: a.height }, { ink: newInk, w: b.width, h: b.height }) : { dx: 0, dy: 0 };
  await yieldFrame();
  const res = overlayRevisions(a, b, offset, { oldInk, newInk });
  const overlay = document.createElement('canvas');
  overlay.width = res.width;
  overlay.height = res.height;
  overlay.getContext('2d')!.putImageData(new ImageData(res.pixels as Uint8ClampedArray<ArrayBuffer>, res.width, res.height), 0, 0);
  const kOld = oldCanvas.width / old.width;
  const kNew = newCanvas.width / neu.width;
  const [ta, tb] = await Promise.all([extractPageText(old.sourceId, old.index).catch(() => null), extractPageText(neu.sourceId, neu.index).catch(() => null)]);
  const diff = diffTokens(originalTokens(ta), originalTokens(tb));
  const text = diff.changes.map((c) => {
    const removed = unionRects(c.removed.map((t) => t.rect));
    const added = unionRects(c.added.map((t) => t.rect));
    const anchor = removed
      ? { x: removed.x * kOld, y: removed.y * kOld, w: removed.w * kOld, h: removed.h * kOld }
      : added
        ? { x: added.x * kNew - offset.dx, y: added.y * kNew - offset.dy, w: added.w * kNew, h: added.h * kNew }
        : null;
    return { ...c, anchor };
  });
  // Les mots modifiés agrandissent les zones qu'ils touchent (cote entière).
  const toOld = (r: Rect, k: number, o: Offset) => ({ x: r.x * k - o.dx, y: r.y * k - o.dy, w: r.w * k, h: r.h * k });
  const zones = mergeTextChanges(
    res.zones,
    diff.changes.map((c) => ({
      rects: [...c.removed.map((t) => toOld(t.rect, kOld, { dx: 0, dy: 0 })), ...c.added.map((t) => toOld(t.rect, kNew, offset))],
      kind: !c.before ? 'added' : !c.after ? 'removed' : 'modified',
    })),
    Math.max(2, kOld),
  );
  return { width: res.width, height: res.height, oldCanvas, newCanvas, overlay, offset, kOld, kNew, zones, text };
}

/** Emplacement lisible d'une zone (« en bas à droite »). */
function zonePlace(z: ChangeZone, w: number, h: number): string {
  const cx = (z.x + z.w / 2) / w;
  const cy = (z.y + z.h / 2) / h;
  const v = cy < 0.34 ? 'en haut' : cy > 0.66 ? 'en bas' : 'au milieu';
  const hz = cx < 0.34 ? 'à gauche' : cx > 0.66 ? 'à droite' : v === 'au milieu' ? '' : 'au centre';
  return v === 'au milieu' && !hz ? 'au centre' : `${v}${hz ? ` ${hz}` : ''}`;
}

/**
 * Réduction d'un rendu en gardant, par bloc, le pixel le plus foncé : les
 * traits fins des plans restent visibles en vue d'ensemble (une réduction
 * classique les ferait pâlir jusqu'à disparaître).
 */
function poolCanvas(src: HTMLCanvasElement, f: number): HTMLCanvasElement {
  const { width: w, height: h } = src;
  const sw = Math.ceil(w / f);
  const sh = Math.ceil(h / f);
  const data = pixels(src).data;
  const out = new ImageData(sw, sh);
  const o = out.data;
  for (let by = 0; by < sh; by++) {
    for (let bx = 0; bx < sw; bx++) {
      let best = 0;
      let bestLum = Infinity;
      for (let y = by * f; y < Math.min(h, by * f + f); y++) {
        for (let x = bx * f; x < Math.min(w, bx * f + f); x++) {
          const p = (y * w + x) * 4;
          const lum = data[p] + data[p + 1] + data[p + 2];
          if (lum < bestLum) {
            bestLum = lum;
            best = p;
          }
        }
      }
      const q = (by * sw + bx) * 4;
      o[q] = data[best];
      o[q + 1] = data[best + 1];
      o[q + 2] = data[best + 2];
      o[q + 3] = 255;
    }
  }
  const c = document.createElement('canvas');
  c.width = sw;
  c.height = sh;
  c.getContext('2d')!.putImageData(out, 0, 0);
  return c;
}

/** Canvas à afficher : version réduite tant que le zoom ne demande pas la pleine résolution. */
function useDisplayCanvas(canvas: HTMLCanvasElement | undefined, cssScale: number, active: boolean): HTMLCanvasElement | undefined {
  const dpr = typeof window === 'undefined' ? 1 : Math.min(window.devicePixelRatio || 1, 3);
  // Facteur fixé par la vue ajustée pour ne pas recalculer à chaque cran de zoom.
  const [factor, setFactor] = useState(1);
  useEffect(() => {
    setFactor(1);
  }, [canvas]);
  const wanted = Math.max(1, Math.round(1 / (cssScale * dpr)));
  useEffect(() => {
    if (wanted > factor) setFactor(wanted);
  }, [wanted, factor]);
  const pooled = pooledCanvas(canvas, active && factor > 1 ? factor : 1);
  // Au-delà de 1,5 pixel affiché par pixel réduit, la pleine résolution reprend la main.
  return pooled && cssScale * dpr * factor <= 1.5 ? pooled : canvas;
}

const poolCache = new WeakMap<HTMLCanvasElement, Map<number, HTMLCanvasElement>>();
function pooledCanvas(canvas: HTMLCanvasElement | undefined, f: number): HTMLCanvasElement | undefined {
  if (!canvas || f <= 1) return undefined;
  let byFactor = poolCache.get(canvas);
  if (!byFactor) poolCache.set(canvas, (byFactor = new Map()));
  let c = byFactor.get(f);
  if (!c) byFactor.set(f, (c = poolCanvas(canvas, f)));
  return c;
}

/** Place un canvas déjà rendu dans le DOM (sans copie). */
function CanvasHost({ canvas, className, style }: { canvas: HTMLCanvasElement; className?: string; style?: React.CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    host.replaceChildren(canvas);
  }, [canvas]);
  return <div ref={ref} className={cn('absolute bg-white', className)} style={style} />;
}

function ZoneBoxes({ zones, scale, shift, selected, onSelect }: { zones: ChangeZone[]; scale: number; shift?: Offset; selected: number | null; onSelect: (i: number) => void }) {
  const dx = shift?.dx ?? 0;
  const dy = shift?.dy ?? 0;
  return (
    <>
      {zones.map((z, i) => {
        const color = ZONE_COLORS[z.kind];
        const pad = 4;
        return (
          <button
            key={i}
            type="button"
            aria-label={`Zone ${i + 1} : ${ZONE_LABELS[z.kind]}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onSelect(i)}
            className={cn('absolute rounded-[3px] transition-[outline-width]', selected === i && 'z-10')}
            style={{
              left: (z.x + dx) * scale - pad,
              top: (z.y + dy) * scale - pad,
              width: z.w * scale + pad * 2,
              height: z.h * scale + pad * 2,
              outline: `${selected === i ? 2.5 : 1.5}px ${selected === i ? 'solid' : 'dashed'} ${color}`,
              background: selected === i ? `color-mix(in srgb, ${color} 10%, transparent)` : undefined,
            }}
          >
            <span className="absolute -top-2.5 -left-2.5 flex size-5 items-center justify-center rounded-full text-[10.5px] font-bold text-white shadow" style={{ background: color }}>
              {i + 1}
            </span>
          </button>
        );
      })}
    </>
  );
}

/** Comparaison de deux révisions d'un plan : superposition, rideau ou côte à côte. */
export function RevisionView() {
  const doc = useDoc();
  const sources = useDocStore((s) => s.sources);
  const reference = useRevision((s) => s.reference);
  const swapped = useRevision((s) => s.swapped);
  const opening = useRevision((s) => s.opening);
  const mobile = useIsMobile();
  const [mode, setMode] = useState<Mode>('overlay');
  const [align, setAlign] = useState(true);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [selectedRow, setSelectedRow] = useState(0);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  /** Première analyse (rapide) en cours, puis affinage en pleine résolution. */
  const [phase, setPhase] = useState<'analyzing' | 'refining' | null>(null);
  const busy = phase === 'analyzing';
  const [error, setError] = useState<string | null>(null);
  const [summaries, setSummaries] = useState<Record<string, Summary>>({});
  const [zone, setZone] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1);
  const [curtain, setCurtain] = useState(50);
  const [marked, setMarked] = useState<Record<string, boolean>>({});
  const viewRef = useRef<HTMLDivElement>(null);
  const view = useElementSize(viewRef);
  const pendingScroll = useRef<{ x: number; y: number } | null>(null);

  const docName = doc?.title ?? 'Document ouvert';

  const oldName = swapped ? docName : (reference?.name ?? '');
  const newName = swapped ? (reference?.name ?? '') : docName;

  // Pages des deux révisions, appariées par leur texte.
  useEffect(() => {
    if (!doc || !reference) return;
    let alive = true;
    setRows(null);
    setSummaries({});
    setMarked({});
    setSelectedRow(0);
    void (async () => {
      const docSides = doc.pages
        .map((p, i) => ({ page: p, i }))
        .filter(({ page }) => page.source && sources[page.source.sourceId])
        .map(({ page, i }) => ({ side: { sourceId: page.source!.sourceId, index: page.source!.index, width: page.width, height: page.height, number: i + 1 } as Side, pageId: page.id }));
      const refSides: Side[] = reference.pages.map((p, i) => ({ sourceId: reference.id, index: i, width: p.width, height: p.height, number: i + 1 }));
      const sig = async (s: Side) => {
        const t = await extractPageText(s.sourceId, s.index).catch(() => null);
        return t ? pageSignature(t.fragments.map((f) => f.str).join(' ')) : null;
      };
      // Même nombre de pages : appariement direct par position (cas courant
      // d'un jeu de plans réindicé), sans attendre la lecture du texte.
      const big = docSides.length === refSides.length || docSides.length > 300 || refSides.length > 300;
      const docSigs = big ? docSides.map(() => null) : await Promise.all(docSides.map((d) => sig(d.side)));
      const refSigs = big ? refSides.map(() => null) : await Promise.all(refSides.map(sig));
      if (!alive) return;
      const oldList = swapped ? docSides.map((d) => d.side) : refSides;
      const newList = swapped ? refSides : docSides.map((d) => d.side);
      const pairs = matchPages(swapped ? docSigs : refSigs, swapped ? refSigs : docSigs);
      setRows(
        pairs.map((p, k) => {
          const docIndex = swapped ? p.old : p.new;
          return {
            key: `${k}:${p.old ?? '-'}:${p.new ?? '-'}`,
            old: p.old !== null ? oldList[p.old] : null,
            new: p.new !== null ? newList[p.new] : null,
            docPageId: docIndex !== null ? docSides[docIndex].pageId : null,
          };
        }),
      );
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reference, swapped, doc?.pages.length]);

  const row = rows?.[selectedRow] ?? null;
  const targetPixels = mobile ? 2_600_000 : 5_200_000;

  // Analyse détaillée de la paire affichée.
  useEffect(() => {
    if (!row?.old || !row.new) {
      setAnalysis(null);
      return;
    }
    let alive = true;
    setPhase('analyzing');
    setError(null);
    setZone(null);
    setZoom(1);
    const publish = (res: Analysis) => {
      setAnalysis(res);
      setZone((z) => (z !== null && z < res.zones.length ? z : null));
      setSummaries((s) => ({ ...s, [row.key]: { zones: res.zones.length, text: res.text.length } }));
    };
    void (async () => {
      try {
        // Aperçu rapide (plans lourds : plusieurs secondes en pleine résolution), puis affinage.
        const quick = await analyze(row.old!, row.new!, Math.min(900_000, targetPixels), align, PRIORITY.visible);
        if (!alive) return;
        publish(quick);
        setPhase('refining');
        const full = await analyze(row.old!, row.new!, targetPixels, align, PRIORITY.visible);
        if (!alive) return;
        publish(full);
        setPhase(null);
      } catch (err) {
        if (!alive) return;
        setError(err instanceof Error ? err.message : String(err));
        setPhase(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [row, align, targetPixels]);

  // Résumé de toutes les paires, en tâche de fond (liste des pages).
  useEffect(() => {
    if (!rows) return;
    let alive = true;
    void (async () => {
      for (const r of rows) {
        if (!alive) return;
        if (!r.old || !r.new) continue;
        try {
          const res = await analyze(r.old, r.new, 700_000, align, PRIORITY.background);
          if (!alive) return;
          setSummaries((s) => (s[r.key] ? s : { ...s, [r.key]: { zones: res.zones.length, text: res.text.length } }));
        } catch {
          /* page illisible : la ligne reste sans résumé */
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [rows, align]);

  // Mise à l'échelle : zoom 1 = page entière visible.
  const pad = mobile ? 12 : 28;
  const sideBySide = mode === 'side' && !mobile;
  const frameW = analysis?.width ?? row?.old?.width ?? row?.new?.width ?? 1;
  const frameH = analysis?.height ?? row?.old?.height ?? row?.new?.height ?? 1;
  const availW = Math.max(120, (view.width - pad * 2 - (sideBySide ? 16 : 0)) / (sideBySide ? 2 : 1));
  const availH = Math.max(120, view.height - pad * 2 - 56);
  const fit = Math.min(availW / frameW, availH / frameH);
  const scale = fit * zoom;
  const dispW = frameW * scale;
  const dispH = frameH * scale;
  const shownOverlay = useDisplayCanvas(analysis?.overlay, scale, mode === 'overlay' || (mobile && mode === 'side'));
  const shownOld = useDisplayCanvas(analysis?.oldCanvas, scale, mode !== 'overlay');
  const shownNew = useDisplayCanvas(analysis?.newCanvas, analysis ? (scale * analysis.kOld) / analysis.kNew : scale, mode !== 'overlay');

  // Défilement demandé après un changement de zoom (zone à centrer).
  useLayoutEffect(() => {
    const el = viewRef.current;
    const target = pendingScroll.current;
    if (!el || !target) return;
    pendingScroll.current = null;
    el.scrollLeft = target.x * scale + pad - el.clientWidth / 2;
    el.scrollTop = target.y * scale + pad - el.clientHeight / 2;
  }, [scale, pad]);

  const focusRect = useCallback(
    (r: Rect) => {
      const z = Math.max(1.5, Math.min(6, Math.min((availW * 0.45) / (r.w * fit), (availH * 0.45) / (r.h * fit))));
      pendingScroll.current = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
      setZoom(z);
      if (Math.abs(z - zoom) < 0.001) {
        // Même zoom : le défilement doit être appliqué tout de suite.
        const el = viewRef.current;
        if (el) {
          el.scrollTo({ left: (r.x + r.w / 2) * fit * z + pad - el.clientWidth / 2, top: (r.y + r.h / 2) * fit * z + pad - el.clientHeight / 2, behavior: 'smooth' });
          pendingScroll.current = null;
        }
      }
    },
    [availW, availH, fit, zoom, pad],
  );

  const selectZone = (i: number) => {
    if (!analysis?.zones[i]) return;
    setZone(i);
    focusRect(analysis.zones[i]);
  };
  const stepZone = (d: number) => {
    const n = analysis?.zones.length ?? 0;
    if (!n) return;
    selectZone(zone === null ? (d > 0 ? 0 : n - 1) : (zone + d + n) % n);
  };
  const zoomBy = (f: number) => {
    const el = viewRef.current;
    if (el) pendingScroll.current = { x: (el.scrollLeft + el.clientWidth / 2 - pad) / scale, y: (el.scrollTop + el.clientHeight / 2 - pad) / scale };
    setZoom((z) => Math.max(1, Math.min(8, z * f)));
  };

  // Ctrl + molette : zoom ; glisser : déplacer le plan.
  useEffect(() => {
    const el = viewRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const at = { x: (el.scrollLeft + px - pad) / scale, y: (el.scrollTop + py - pad) / scale };
      const next = Math.max(1, Math.min(8, zoom * Math.exp(-e.deltaY * 0.0022)));
      setZoom(next);
      requestAnimationFrame(() => {
        el.scrollLeft = at.x * fit * next + pad - px;
        el.scrollTop = at.y * fit * next + pad - py;
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [scale, zoom, fit, pad]);

  const drag = useRef<{ x: number; y: number; sl: number; st: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || e.pointerType === 'touch') return;
    const el = viewRef.current!;
    drag.current = { x: e.clientX, y: e.clientY, sl: el.scrollLeft, st: el.scrollTop };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const el = viewRef.current!;
    el.scrollLeft = d.sl - (e.clientX - d.x);
    el.scrollTop = d.st - (e.clientY - d.y);
  };
  const endDrag = () => {
    drag.current = null;
  };

  const curtainDrag = (e: React.PointerEvent) => {
    e.stopPropagation();
    const host = (e.currentTarget as HTMLElement).parentElement!;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const r = host.getBoundingClientRect();
      setCurtain(Math.max(0, Math.min(100, ((ev.clientX - r.left) / r.width) * 100)));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  /** Pose un nuage de révision autour de chaque zone, sur la page du document ouvert. */
  const markOnDocument = () => {
    if (!analysis || !row?.docPageId || !analysis.zones.length) return;
    const page = doc?.pages.find((p) => p.id === row.docPageId);
    if (!page) return;
    const docIsNew = !swapped;
    const k = docIsNew ? analysis.kNew : analysis.kOld;
    const shift = docIsNew ? analysis.offset : { dx: 0, dy: 0 };
    const author = authorName();
    const clouds: ShapeElement[] = analysis.zones.map((z) => {
      const m = 5;
      const x = Math.max(0, (z.x + shift.dx) / k - m);
      const y = Math.max(0, (z.y + shift.dy) / k - m);
      const w = Math.min(page.width - x, z.w / k + m * 2);
      const h = Math.min(page.height - y, z.h / k + m * 2);
      return { id: uid('el_'), rect: { x, y, w: Math.max(w, 14), h: Math.max(h, 14) }, createdAt: Date.now(), author, type: 'shape', fill: '#FFFFFF', fillOpacity: 0, stroke: '#E11D48', strokeWidth: 1.2, cloud: true };
    });
    const ok = apply(`Nuages de révision (${clouds.length})`, (d) => {
      findPage(d, page.id)?.elements.push(...clouds);
    });
    if (ok === false) return;
    setMarked((m) => ({ ...m, [row.key]: true }));
    const pageNumber = (doc?.pages.findIndex((p) => p.id === page.id) ?? 0) + 1;
    toast.success(`${clouds.length} nuage${clouds.length > 1 ? 's' : ''} de révision ajouté${clouds.length > 1 ? 's' : ''}`, `Page ${pageNumber} du document — annulable (Ctrl+Z).`, {
      label: 'Voir',
      run: () => {
        closeRevision();
        useUiStore.getState().scrollToPage(page.id);
      },
    });
  };

  const goToDocument = () => {
    if (!row?.docPageId) return;
    const id = row.docPageId;
    closeRevision();
    useUiStore.getState().scrollToPage(id);
  };

  if (!doc || !reference) return null;
  const count = rows?.length ?? 0;
  const summary = row ? summaries[row.key] : undefined;
  const identical = analysis && !analysis.zones.length && !analysis.text.length;

  const legend =
    mode === 'overlay' ? (
      <>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: ZONE_COLORS.removed }} /> {mobile ? 'Retiré' : 'Seulement dans l’ancienne'}</span>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: ZONE_COLORS.added }} /> {mobile ? 'Ajouté' : 'Seulement dans la nouvelle'}</span>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-fg-subtle" /> Inchangé</span>
      </>
    ) : mode === 'curtain' ? (
      <span>Glissez la poignée : ancienne à gauche, nouvelle à droite</span>
    ) : (
      <span>Ancienne à gauche, nouvelle à droite</span>
    );

  const pageList = (
    <div className="space-y-1 p-2">
      {rows === null && (
        <p className="flex items-center gap-2 px-2 py-3 text-[12px] text-fg-muted">
          <Loader2 className="size-3.5 animate-spin" /> Appariement des pages…
        </p>
      )}
      {rows?.map((r, i) => {
        const s = summaries[r.key];
        const status = !r.old ? { t: 'Nouvelle page', c: 'bg-success/15 text-success' } : !r.new ? { t: 'Retirée', c: 'bg-danger/15 text-danger' } : !s ? null : s.zones || s.text ? { t: `${s.zones} zone${s.zones > 1 ? 's' : ''}`, c: 'bg-warning/15 text-warning' } : { t: 'Identique', c: 'bg-subtle text-fg-subtle' };
        return (
          <button
            key={r.key}
            type="button"
            onClick={() => setSelectedRow(i)}
            className={cn('flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12px] transition-colors', i === selectedRow ? 'bg-accent-soft text-fg' : 'text-fg-muted hover:bg-hover')}
          >
            <span className="min-w-0 flex-1 truncate tabular-nums">
              {r.old ? `p. ${r.old.number}` : '—'} <ArrowRight className="inline size-3 text-fg-subtle" /> {r.new ? `p. ${r.new.number}` : '—'}
            </span>
            {status ? <span className={cn('shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-semibold', status.c)}>{status.t}</span> : <Loader2 className="size-3 shrink-0 animate-spin text-fg-subtle" />}
          </button>
        );
      })}
    </div>
  );

  const changesPanel = analysis && (
    <div className="space-y-4 p-3">
      <div>
        <p className="mb-1.5 text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">Zones modifiées · {analysis.zones.length}</p>
        {!analysis.zones.length && <p className="text-[12px] text-fg-muted">Aucune différence de dessin.</p>}
        <div className="space-y-1">
          {analysis.zones.map((z, i) => (
            <button
              key={i}
              type="button"
              onClick={() => selectZone(i)}
              className={cn('flex w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-[12px] transition-colors', zone === i ? 'border-accent bg-accent-soft' : 'border-line bg-subtle hover:border-line-strong')}
            >
              <span className="flex size-5 shrink-0 items-center justify-center rounded-full text-[10.5px] font-bold text-white" style={{ background: ZONE_COLORS[z.kind] }}>
                {i + 1}
              </span>
              <span className="font-medium text-fg">{ZONE_LABELS[z.kind]}</span>
              <span className="truncate text-fg-muted">{zonePlace(z, analysis.width, analysis.height)}</span>
            </button>
          ))}
        </div>
      </div>
      {analysis.text.length > 0 && (
        <div>
          <p className="mb-1.5 text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">Texte modifié · {analysis.text.length}</p>
          <div className="space-y-1">
            {analysis.text.slice(0, 120).map((c, i) => (
              <button
                key={i}
                type="button"
                disabled={!c.anchor}
                onClick={() => c.anchor && focusRect(c.anchor)}
                className="w-full rounded-lg border border-line bg-subtle px-2.5 py-1.5 text-left text-[12px] leading-snug transition-colors hover:border-line-strong"
              >
                {c.before && <del className="rounded-[2px] bg-danger/15 text-danger/90">{c.before.length > 70 ? `${c.before.slice(0, 70)}…` : c.before}</del>}
                {c.before && c.after && <ArrowRight className="mx-1 inline size-3 text-fg-subtle" />}
                {c.after && <ins className="rounded-[2px] bg-success/20 text-success no-underline">{c.after.length > 70 ? `${c.after.slice(0, 70)}…` : c.after}</ins>}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  const single = row && (!row.old || !row.new) ? (row.old ?? row.new) : null;

  return (
    <div className="flex size-full flex-col" data-revision-view>
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-panel/70 px-3 py-1.5 sm:px-4">
        <GitCompareArrows className="size-4 text-accent-fg" />
        <span className="text-[13px] font-semibold text-fg">Révisions</span>
        <div className="flex min-w-0 items-center gap-1.5 text-[11.5px]">
          <span className="flex min-w-0 items-center gap-1.5 rounded-full border border-line bg-subtle px-2 py-0.5" title={oldName}>
            <span className="size-2 shrink-0 rounded-full" style={{ background: ZONE_COLORS.removed }} />
            <span className="text-fg-subtle">Ancienne</span>
            <span className="max-w-[160px] truncate font-medium text-fg">{oldName}</span>
          </span>
          <IconButton label="Inverser ancienne et nouvelle" size="sm" onClick={swapRevisions}>
            <ArrowLeftRight className="size-3.5" />
          </IconButton>
          <span className="flex min-w-0 items-center gap-1.5 rounded-full border border-line bg-subtle px-2 py-0.5" title={newName}>
            <span className="size-2 shrink-0 rounded-full" style={{ background: ZONE_COLORS.added }} />
            <span className="text-fg-subtle">Nouvelle</span>
            <span className="max-w-[160px] truncate font-medium text-fg">{newName}</span>
          </span>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2 sm:gap-3">
          <Segmented
            value={mobile && mode === 'side' ? 'overlay' : mode}
            onChange={setMode}
            className={mobile ? 'w-[190px]' : 'w-[300px]'}
            options={[
              { value: 'overlay' as const, label: 'Superposition', title: 'Les deux révisions l’une sur l’autre : rouge = retiré, vert = ajouté' },
              { value: 'curtain' as const, label: 'Rideau', title: 'Une poignée à glisser pour passer de l’une à l’autre' },
              ...(mobile ? [] : [{ value: 'side' as const, label: 'Côte à côte' }]),
            ]}
          />
          <Switch checked={align} onCheckedChange={setAlign} label="Recaler" />
          {!mobile && (
            <Button size="sm" variant="ghost" icon={opening ? <Loader2 className="size-3.5 animate-spin" /> : <FileUp className="size-3.5" />} onClick={() => void compareWithRevision()}>
              Autre fichier…
            </Button>
          )}
          <IconButton label="Fermer la comparaison" shortcut="Échap" onClick={closeRevision}>
            <X className="size-4" />
          </IconButton>
        </div>
      </div>
      <div className="flex min-h-0 flex-1">
        {!mobile && <aside className="mz-scroll w-[190px] shrink-0 overflow-y-auto border-r border-line bg-panel">{pageList}</aside>}
        <div className="relative min-w-0 flex-1">
          <div
            ref={viewRef}
            className={cn('mz-scroll mz-workspace-grid size-full overflow-auto', zoom > 1 && 'cursor-grab active:cursor-grabbing')}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            <div className="relative" style={{ width: Math.max(view.width, (sideBySide ? dispW * 2 + 16 : dispW) + pad * 2), minHeight: dispH + pad * 2 + 56 }}>
              <div className="sticky left-0 z-20 flex justify-center pt-2.5" style={{ width: view.width || undefined }}>
                <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 rounded-2xl border border-line bg-panel/90 px-4 py-1.5 text-[11.5px] text-fg-muted shadow-sm backdrop-blur sm:rounded-full">{legend}</div>
              </div>
              <div className="absolute" style={{ left: Math.max(pad, (view.width - (sideBySide ? dispW * 2 + 16 : dispW)) / 2), top: pad + 44 }}>
                {analysis && row?.old && row.new && (
                  <>
                    {mode === 'overlay' || (mobile && mode === 'side') ? (
                      <div className="mz-page-shadow relative" style={{ width: dispW, height: dispH }}>
                        <CanvasHost canvas={shownOverlay ?? analysis.overlay} className="inset-0" />
                        <ZoneBoxes zones={analysis.zones} scale={scale} selected={zone} onSelect={selectZone} />
                      </div>
                    ) : mode === 'curtain' ? (
                      <div className="mz-page-shadow relative overflow-hidden" style={{ width: dispW, height: dispH }}>
                        <CanvasHost canvas={shownOld ?? analysis.oldCanvas} className="inset-0" />
                        <div className="absolute inset-0 overflow-hidden" style={{ clipPath: `inset(0 0 0 ${curtain}%)` }}>
                          <CanvasHost
                            canvas={shownNew ?? analysis.newCanvas}
                            style={{ left: -analysis.offset.dx * scale, top: -analysis.offset.dy * scale, width: analysis.newCanvas.width * scale, height: analysis.newCanvas.height * scale }}
                          />
                        </div>
                        <ZoneBoxes zones={analysis.zones} scale={scale} selected={zone} onSelect={selectZone} />
                        <div
                          role="slider"
                          aria-label="Rideau entre l’ancienne et la nouvelle révision"
                          aria-valuenow={Math.round(curtain)}
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'ArrowLeft') setCurtain((c) => Math.max(0, c - 5));
                            if (e.key === 'ArrowRight') setCurtain((c) => Math.min(100, c + 5));
                          }}
                          onPointerDown={curtainDrag}
                          className="absolute top-0 bottom-0 z-20 w-6 -translate-x-1/2 cursor-ew-resize touch-none"
                          style={{ left: `${curtain}%` }}
                        >
                          <div className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-accent shadow" />
                          <div className="sticky top-1/2 left-0 flex h-9 w-6 items-center justify-center rounded-full bg-accent text-white shadow-lg">
                            <ArrowLeftRight className="size-3.5" />
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="flex gap-4">
                        <div className="mz-page-shadow relative" style={{ width: dispW, height: dispH }}>
                          <CanvasHost canvas={shownOld ?? analysis.oldCanvas} className="inset-0" />
                          <ZoneBoxes zones={analysis.zones} scale={scale} selected={zone} onSelect={selectZone} />
                        </div>
                        <div className="mz-page-shadow relative overflow-hidden" style={{ width: dispW, height: dispH }}>
                          <CanvasHost canvas={shownNew ?? analysis.newCanvas} style={{ left: 0, top: 0, width: analysis.newCanvas.width * scale, height: analysis.newCanvas.height * scale }} />
                          <ZoneBoxes zones={analysis.zones} scale={scale} shift={analysis.offset} selected={zone} onSelect={selectZone} />
                        </div>
                      </div>
                    )}
                  </>
                )}
                {single && <SingleSide side={single} kind={row?.old ? 'removed' : 'added'} width={(availW * zoom)} height={availH * zoom} />}
              </div>
            </div>
          </div>
          <AnimatePresence>
            {(busy || error || identical) && (
              <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="pointer-events-none absolute inset-x-0 top-14 z-30 flex justify-center px-3">
                <div className={cn('pointer-events-auto flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-[12px] shadow-lg', error ? 'border-danger/40 bg-panel text-danger' : 'border-line bg-panel text-fg')}>
                  {busy ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin text-accent-fg" /> Analyse des deux révisions…
                    </>
                  ) : error ? (
                    <>Analyse impossible : {error}</>
                  ) : (
                    <>
                      <Check className="size-3.5 text-success" /> Aucune différence sur cette page
                    </>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
          {phase === 'refining' && (
            <div className="pointer-events-none absolute top-14 right-4 z-30 flex items-center gap-1.5 rounded-full border border-line bg-panel/90 px-2.5 py-1 text-[11px] text-fg-muted shadow">
              <Loader2 className="size-3 animate-spin" /> Affinage de l’image…
            </div>
          )}
          {/* Barre flottante : zoom, zones, pages (téléphone). */}
          <div className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center px-3">
            <div className="mz-glass pointer-events-auto flex items-center gap-1 rounded-full border border-line px-1.5 py-1 shadow-lg shadow-black/20">
              {mobile && count > 1 && (
                <>
                  <IconButton label="Page précédente" size="sm" disabled={selectedRow === 0} onClick={() => setSelectedRow((i) => Math.max(0, i - 1))}>
                    <ChevronLeft className="size-4" />
                  </IconButton>
                  <span className="px-1 text-[11.5px] tabular-nums text-fg-muted">
                    {selectedRow + 1}/{count}
                  </span>
                  <IconButton label="Page suivante" size="sm" disabled={selectedRow >= count - 1} onClick={() => setSelectedRow((i) => Math.min(count - 1, i + 1))}>
                    <ChevronRight className="size-4" />
                  </IconButton>
                  <span className="mx-1 h-5 w-px bg-line" />
                </>
              )}
              <IconButton label="Zoom arrière" size="sm" disabled={zoom <= 1} onClick={() => zoomBy(1 / 1.5)}>
                <Minus className="size-4" />
              </IconButton>
              <button type="button" onClick={() => setZoom(1)} className="min-w-12 rounded-full px-1.5 py-1 text-[11.5px] font-medium tabular-nums text-fg-muted hover:bg-hover" title="Page entière">
                {zoom <= 1.001 ? 'Ajusté' : `${Math.round(zoom * 100)} %`}
              </button>
              <IconButton label="Zoom avant" size="sm" disabled={zoom >= 8} onClick={() => zoomBy(1.5)}>
                <Plus className="size-4" />
              </IconButton>
              {analysis && analysis.zones.length > 0 && (
                <>
                  <span className="mx-1 h-5 w-px bg-line" />
                  <IconButton label="Zone précédente" size="sm" onClick={() => stepZone(-1)}>
                    <ChevronLeft className="size-4" />
                  </IconButton>
                  <span className="px-1 text-[11.5px] font-medium tabular-nums text-fg">
                    Zone {zone === null ? '–' : zone + 1}/{analysis.zones.length}
                  </span>
                  <IconButton label="Zone suivante" size="sm" onClick={() => stepZone(1)}>
                    <ChevronRight className="size-4" />
                  </IconButton>
                </>
              )}
            </div>
          </div>
        </div>
        {!mobile && (
          <aside className="mz-scroll hidden w-[290px] shrink-0 flex-col overflow-y-auto border-l border-line bg-panel lg:flex">
            <div className="sticky top-0 z-10 border-b border-line bg-panel px-3 py-2.5">
              <p className="text-[12px] font-semibold text-fg">Modifications{summary ? ` · ${summary.zones} zone${summary.zones > 1 ? 's' : ''}` : ''}</p>
              <p className="mt-0.5 text-[11px] text-fg-subtle">Cliquez une zone pour l’agrandir.</p>
            </div>
            <div className="flex-1">{changesPanel}</div>
            {analysis && row?.docPageId && (
              <div className="sticky bottom-0 space-y-1.5 border-t border-line bg-panel p-3">
                <Button
                  className="w-full"
                  variant={marked[row.key] ? 'secondary' : 'primary'}
                  disabled={!analysis.zones.length || marked[row.key]}
                  icon={marked[row.key] ? <Check className="size-4" /> : <Cloud className="size-4" />}
                  onClick={markOnDocument}
                >
                  {marked[row.key] ? 'Zones marquées sur le document' : 'Marquer les zones sur le document'}
                </Button>
                <Button className="w-full" variant="ghost" icon={<FileSearch className="size-4" />} onClick={goToDocument}>
                  Voir la page dans le document
                </Button>
              </div>
            )}
          </aside>
        )}
      </div>
      {mobile && analysis && row?.docPageId && analysis.zones.length > 0 && (
        <div className="flex shrink-0 gap-2 border-t border-line bg-panel px-3 py-2">
          <Button className="flex-1" size="sm" variant="primary" disabled={marked[row.key]} icon={<Cloud className="size-4" />} onClick={markOnDocument}>
            {marked[row.key] ? 'Zones marquées' : `Marquer ${analysis.zones.length} zone${analysis.zones.length > 1 ? 's' : ''}`}
          </Button>
          <Button size="sm" variant="ghost" icon={<Scan className="size-4" />} onClick={goToDocument}>
            Voir
          </Button>
        </div>
      )}
    </div>
  );
}

/** Page présente dans une seule des deux révisions. */
function SingleSide({ side, kind, width, height }: { side: Side; kind: 'added' | 'removed'; width: number; height: number }) {
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const scale = Math.min(width / side.width, height / side.height);
  useEffect(() => {
    const h = renderPage(side.sourceId, side.index, Math.min(3, scale * 1.5));
    h.promise.then((c) => c && setCanvas(c), () => undefined);
    return () => h.cancel();
  }, [side, scale]);
  const color = ZONE_COLORS[kind];
  return (
    <div>
      <p className="mb-2 text-[12px] font-medium" style={{ color }}>
        {kind === 'added' ? `Page ${side.number} : nouvelle dans cette révision` : `Page ${side.number} : retirée dans la nouvelle révision`}
      </p>
      <div className="mz-page-shadow relative" style={{ width: side.width * scale, height: side.height * scale, outline: `2px solid ${color}` }}>
        {canvas ? <CanvasHost canvas={canvas} className="inset-0" /> : <div className="mz-skeleton absolute inset-0 rounded-none" />}
      </div>
    </div>
  );
}

