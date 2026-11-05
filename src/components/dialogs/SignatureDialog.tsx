import { Eraser, PenTool, Signature, Trash2, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, IconButton } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Switch } from '@/components/ui/Field';
import { inkPaths, pressureWidth, simplifyPoints } from '@/engine/ink';
import { cn } from '@/lib/cn';
import { placeSignature } from '@/state/mediaActions';
import { useSettings, type SavedSignature } from '@/state/settingsStore';
import type { InkStroke } from '@/state/types';
import { useUiStore } from '@/state/uiStore';

const PAD_W = 560;
const PAD_H = 200;
const COLORS = ['#1E3A8A', '#111827', '#2563EB'];

/** Point du pavé ; `p` : pression du stylet (S-Pen), absente à la souris et au doigt. */
type Pt = { x: number; y: number; p?: number };

/** Normalise des tracés absolus dans leur boîte englobante. */
function normalize(strokes: Pt[][]): { strokes: InkStroke[]; aspect: number } | null {
  const all = strokes.flat();
  if (all.length < 2) return null;
  const x0 = Math.min(...all.map((p) => p.x));
  const y0 = Math.min(...all.map((p) => p.y));
  const w = Math.max(4, Math.max(...all.map((p) => p.x)) - x0);
  const h = Math.max(4, Math.max(...all.map((p) => p.y)) - y0);
  return {
    aspect: w / h,
    strokes: strokes.map((s) => {
      const kept = simplifyPoints(s, s.some((p) => p.p !== undefined) ? 0.35 : 0.6);
      return {
        points: kept.map((p) => [Math.round(((p.x - x0) / w) * 1e4) / 1e4, Math.round(((p.y - y0) / h) * 1e4) / 1e4] as [number, number]),
        ...(kept.some((p) => p.p !== undefined) ? { pressures: kept.map((p) => Math.round((p.p ?? 0.5) * 1000) / 1000) } : {}),
      };
    }),
  };
}

function SignaturePaths({ strokes, w, h, color }: { strokes: InkStroke[]; w: number; h: number; color: string }) {
  const { stroke, fill } = inkPaths(strokes, w, h, 1.6);
  return (
    <>
      {stroke && <path d={stroke} fill="none" stroke={color} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />}
      {fill && <path d={fill} fill={color} />}
    </>
  );
}

function SavedThumb({ sig, onPlace, onDelete }: { sig: SavedSignature; onPlace: () => void; onDelete: () => void }) {
  const w = 120;
  const h = Math.max(24, Math.min(56, w / sig.aspect));
  return (
    <div className="group relative">
      <button type="button" onClick={onPlace} className="flex h-16 w-[136px] items-center justify-center rounded-lg border border-line bg-white transition-colors hover:border-accent/60" title="Placer cette signature">
        <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="overflow-visible">
          <SignaturePaths strokes={sig.strokes} w={w} h={h} color={sig.color} />
        </svg>
      </button>
      <button
        type="button"
        aria-label="Supprimer la signature"
        onClick={onDelete}
        className="absolute -top-1.5 -right-1.5 hidden size-5 items-center justify-center rounded-full bg-elevated text-fg-muted shadow ring-1 ring-line group-hover:flex hover:text-danger"
      >
        <Trash2 className="size-3" />
      </button>
    </div>
  );
}

export function SignatureDialog() {
  const open = useUiStore((s) => s.dialog === 'signature');
  const setDialog = useUiStore((s) => s.openDialog);
  const saved = useSettings((s) => s.signatures);
  const addSignature = useSettings((s) => s.addSignature);
  const deleteSignature = useSettings((s) => s.deleteSignature);
  const [strokes, setStrokes] = useState<Pt[][]>([]);
  const [color, setColor] = useState(COLORS[0]);
  const [width, setWidth] = useState(1.6);
  const [remember, setRemember] = useState(true);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef<Pt[] | null>(null);

  useEffect(() => {
    if (open) setStrokes([]);
  }, [open]);

  const redraw = useCallback(
    (extra?: Pt[]) => {
      const c = canvasRef.current;
      if (!c) return;
      const dpr = window.devicePixelRatio || 1;
      if (c.width !== PAD_W * dpr) {
        c.width = PAD_W * dpr;
        c.height = PAD_H * dpr;
      }
      const ctx = c.getContext('2d', { desynchronized: true })!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, PAD_W, PAD_H);
      ctx.strokeStyle = color;
      ctx.lineWidth = width * 1.6;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const list = extra ? [...strokes, extra] : strokes;
      const ink: InkStroke[] = list.map((s) => ({
        points: s.map((p) => [p.x, p.y] as [number, number]),
        ...(s.some((p) => p.p !== undefined) ? { pressures: s.map((p) => p.p ?? 0.5) } : {}),
      }));
      const { stroke, fill } = inkPaths(ink, 1, 1, width * 1.6);
      ctx.fillStyle = color;
      if (stroke) ctx.stroke(new Path2D(stroke));
      if (fill) ctx.fill(new Path2D(fill));
    },
    [strokes, color, width],
  );

  /** Segment dessiné tout de suite (faible latence), sans redessiner le pavé. */
  const drawSegment = (a: Pt, b: Pt) => {
    const c = canvasRef.current;
    const ctx = c?.getContext('2d', { desynchronized: true });
    if (!c || !ctx) return;
    const k = c.width / PAD_W;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = a.p !== undefined && b.p !== undefined ? pressureWidth((a.p + b.p) / 2, width * 1.6) : width * 1.6;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  };

  useEffect(() => {
    if (open) requestAnimationFrame(() => redraw());
  }, [open, redraw]);

  const pos = (e: PointerEvent | React.PointerEvent): Pt => {
    const r = canvasRef.current!.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / r.width) * PAD_W,
      y: ((e.clientY - r.top) / r.height) * PAD_H,
      p: e.pointerType === 'pen' ? (e.pressure > 0 ? e.pressure : 0.5) : undefined,
    };
  };

  const place = (sig: Pick<SavedSignature, 'strokes' | 'aspect' | 'color' | 'width'>) => {
    placeSignature(sig);
    setDialog(null);
  };

  const confirm = () => {
    const n = normalize(strokes);
    if (!n) return;
    const sig = { strokes: n.strokes, aspect: n.aspect, color, width };
    if (remember) addSignature({ ...sig, name: `Signature ${saved.length + 1}` });
    place(sig);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => setDialog(o ? 'signature' : null)}
      title="Signature"
      description="Signez à la souris, au stylet ou au doigt. La signature est vectorielle et reste nette à toutes les tailles."
      icon={<Signature className="size-4" />}
      width={640}
      footer={
        <>
          <div className="mr-auto">
            <Switch checked={remember} onCheckedChange={setRemember} label="Mémoriser sur cet appareil" />
          </div>
          <Button variant="ghost" onClick={() => setDialog(null)}>
            Annuler
          </Button>
          <Button variant="primary" icon={<PenTool className="size-4" />} disabled={strokes.length === 0} onClick={confirm}>
            Placer la signature
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="relative overflow-hidden rounded-xl border border-line bg-white">
          <canvas
            ref={canvasRef}
            className="block w-full touch-none"
            style={{ aspectRatio: `${PAD_W} / ${PAD_H}`, cursor: 'crosshair' }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              drawing.current = [pos(e)];
            }}
            onPointerMove={(e) => {
              if (!drawing.current) return;
              // Tous les échantillons du stylet (jusqu'à 240 Hz), pas seulement un par image.
              const native = e.nativeEvent;
              const samples = typeof native.getCoalescedEvents === 'function' && native.getCoalescedEvents().length ? native.getCoalescedEvents() : [native];
              for (const ev of samples) {
                const p = pos(ev);
                const last = drawing.current[drawing.current.length - 1];
                if (Math.hypot(p.x - last.x, p.y - last.y) < 0.8) continue;
                drawing.current.push(p);
                drawSegment(last, p);
              }
            }}
            onPointerUp={() => {
              const s = drawing.current;
              drawing.current = null;
              // Tracé définitif : contour lissé (largeur variable au stylet).
              if (s && s.length) setStrokes((prev) => [...prev, s]);
            }}
          />
          <div className="pointer-events-none absolute right-10 bottom-10 left-10 border-b border-dashed border-slate-300" />
          <span className="pointer-events-none absolute bottom-3 left-10 text-[11px] text-slate-400">Signez au-dessus de la ligne</span>
          {strokes.length === 0 && (
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-[13px] text-slate-400">Dessinez votre signature ici</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`Encre ${c}`}
              onClick={() => setColor(c)}
              className={cn('size-6 rounded-full ring-1 ring-line-strong', color === c && 'outline-2 outline-offset-2 outline-accent')}
              style={{ background: c }}
            />
          ))}
          <div className="mx-2 h-5 w-px bg-line" />
          {[1, 1.6, 2.4].map((w) => (
            <button key={w} type="button" onClick={() => setWidth(w)} className={cn('flex size-7 items-center justify-center rounded-md hover:bg-hover', width === w && 'bg-accent-soft')} aria-label={`Épaisseur ${w}`}>
              <span className="rounded-full bg-fg" style={{ width: 3 + w * 2.5, height: 3 + w * 2.5 }} />
            </button>
          ))}
          <div className="ml-auto flex items-center gap-1">
            <IconButton label="Annuler le dernier trait" disabled={!strokes.length} onClick={() => setStrokes((s) => s.slice(0, -1))}>
              <Undo2 className="size-4" />
            </IconButton>
            <IconButton label="Effacer" disabled={!strokes.length} onClick={() => setStrokes([])}>
              <Eraser className="size-4" />
            </IconButton>
          </div>
        </div>
        {saved.length > 0 && (
          <div>
            <p className="mb-2 text-[11.5px] font-medium text-fg-muted">Signatures enregistrées</p>
            <div className="flex flex-wrap gap-2">
              {saved.map((s) => (
                <SavedThumb key={s.id} sig={s} onPlace={() => place(s)} onDelete={() => deleteSignature(s.id)} />
              ))}
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
