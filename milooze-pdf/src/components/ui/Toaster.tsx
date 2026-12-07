import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, CheckCircle2, Info, Loader2, X, XCircle } from 'lucide-react';
import { useEffect } from 'react';
import { useIsMobile } from '@/hooks/useMedia';
import { cn } from '@/lib/cn';
import { useToasts, type Toast } from '@/state/toastStore';

const ICONS = {
  success: <CheckCircle2 className="size-4 text-success" />,
  error: <XCircle className="size-4 text-danger" />,
  warning: <AlertTriangle className="size-4 text-warning" />,
  info: <Info className="size-4 text-accent-fg" />,
  loading: <Loader2 className="size-4 animate-spin text-accent-fg" />,
};

function ToastItem({ t }: { t: Toast }) {
  const dismiss = useToasts((s) => s.dismiss);
  useEffect(() => {
    if (!t.duration) return;
    const timer = setTimeout(() => dismiss(t.id), t.duration);
    return () => clearTimeout(timer);
  }, [t.id, t.duration, t.kind, t.title, dismiss]);
  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 16, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, x: 24, transition: { duration: 0.15 } }}
      transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      role={t.kind === 'error' ? 'alert' : 'status'}
      className="mz-pop pointer-events-auto relative w-full overflow-hidden rounded-lg bg-elevated sm:w-[360px]"
    >
      <div className="flex items-start gap-3 px-3.5 py-3">
        <div className="mt-px">{ICONS[t.kind]}</div>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] leading-snug font-medium text-fg">{t.title}</p>
          {t.description && <p className="mt-0.5 text-[12px] leading-snug text-fg-muted">{t.description}</p>}
        </div>
        {t.action && (
          <button
            type="button"
            onClick={() => {
              t.action!.run();
              dismiss(t.id);
            }}
            className="shrink-0 rounded-md px-2 py-1 text-[12px] font-medium text-accent-fg hover:bg-accent-soft"
          >
            {t.action.label}
          </button>
        )}
        {t.kind !== 'loading' && (
          <button
            type="button"
            aria-label="Fermer"
            onClick={() => dismiss(t.id)}
            className="-mr-1 flex size-5 shrink-0 items-center justify-center rounded text-fg-subtle hover:bg-hover hover:text-fg"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
      {typeof t.progress === 'number' && (
        <div className="h-0.5 w-full bg-line">
          <div className={cn('h-full bg-accent transition-[width] duration-200')} style={{ width: `${Math.round(t.progress * 100)}%` }} />
        </div>
      )}
    </motion.div>
  );
}

export function Toaster() {
  const toasts = useToasts((s) => s.toasts);
  const mobile = useIsMobile();
  return (
    <div
      className={cn(
        'pointer-events-none fixed z-[120] flex flex-col gap-2',
        // Téléphone : au-dessus de la barre d'outils du pouce, sur toute la largeur.
        mobile ? 'inset-x-3 bottom-[calc(72px+env(safe-area-inset-bottom))] items-stretch' : 'right-4 bottom-10 items-end',
      )}
    >
      <AnimatePresence initial={false}>
        {toasts.map((t) => (
          <ToastItem key={t.id} t={t} />
        ))}
      </AnimatePresence>
    </div>
  );
}
