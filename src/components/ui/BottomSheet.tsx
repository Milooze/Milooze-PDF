import { Dialog as D } from 'radix-ui';
import { AnimatePresence, motion, useDragControls, type PanInfo } from 'framer-motion';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

/**
 * Tiroir coulissant (mobile) : glisser la poignée vers le bas ou toucher le
 * fond le ferme. Le contenu défile indépendamment de la page.
 */
export function BottomSheet({
  open,
  onOpenChange,
  title,
  actions,
  children,
  className,
  height = 'auto',
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  /** « auto » : selon le contenu (85 % max) ; « tall » : 85 % de l'écran. */
  height?: 'auto' | 'tall';
}) {
  const drag = useDragControls();
  const onDragEnd = (_: unknown, info: PanInfo) => {
    if (info.offset.y > 90 || info.velocity.y > 600) onOpenChange(false);
  };
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <D.Portal forceMount>
            <D.Overlay asChild forceMount>
              <motion.div
                className="fixed inset-0 z-[70] bg-black/45"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18 }}
              />
            </D.Overlay>
            <D.Content asChild forceMount aria-describedby={undefined}>
              <motion.div
                className={cn(
                  'fixed inset-x-0 bottom-0 z-[71] flex max-h-[82dvh] flex-col rounded-t-2xl border-t border-line bg-panel text-fg shadow-2xl outline-none',
                  // Hauteur limitée : l'en-tête du tiroir reste à portée du pouce.
                  height === 'tall' && 'h-[78dvh]',
                  className,
                )}
                initial={{ y: '100%' }}
                animate={{ y: 0 }}
                exit={{ y: '100%' }}
                transition={{ type: 'spring', stiffness: 420, damping: 40 }}
                drag="y"
                dragListener={false}
                dragControls={drag}
                dragConstraints={{ top: 0, bottom: 0 }}
                dragElastic={{ top: 0, bottom: 0.6 }}
                onDragEnd={onDragEnd}
              >
                <div
                  className="shrink-0 cursor-grab touch-none pt-2 pb-1 active:cursor-grabbing"
                  onPointerDown={(e) => drag.start(e)}
                >
                  <div className="mx-auto h-1 w-10 rounded-full bg-line-strong" aria-hidden />
                  <div className="flex min-h-10 items-center gap-2 px-4 pt-1">
                    <D.Title className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-tight">{title}</D.Title>
                    {actions}
                  </div>
                </div>
                <div className="mz-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[max(12px,env(safe-area-inset-bottom))]">{children}</div>
              </motion.div>
            </D.Content>
          </D.Portal>
        )}
      </AnimatePresence>
    </D.Root>
  );
}
