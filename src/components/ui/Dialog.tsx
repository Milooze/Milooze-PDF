import { Dialog as D } from 'radix-ui';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useIsMobile } from '@/hooks/useMedia';
import { cn } from '@/lib/cn';

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  width = 520,
  className,
  bodyClassName,
  hideClose,
  icon,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  className?: string;
  bodyClassName?: string;
  hideClose?: boolean;
  icon?: ReactNode;
}) {
  // Téléphone : la fenêtre devient une feuille ancrée en bas d'écran.
  const mobile = useIsMobile();
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <D.Portal forceMount>
            <D.Overlay asChild forceMount>
              <motion.div
                className="fixed inset-0 z-[80] bg-black/50 backdrop-blur-[2px]"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
              />
            </D.Overlay>
            <D.Content asChild forceMount>
              <motion.div
                className={cn(
                  mobile
                    ? 'fixed inset-x-0 bottom-0 z-[81] flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-line bg-panel pb-[env(safe-area-inset-bottom)] text-fg outline-none'
                    : 'mz-pop fixed top-1/2 left-1/2 z-[81] flex max-h-[min(88vh,860px)] w-[calc(100vw-32px)] flex-col overflow-hidden rounded-xl border border-line bg-panel text-fg outline-none',
                  className,
                )}
                style={mobile ? undefined : { maxWidth: width, x: '-50%', y: '-50%' }}
                initial={mobile ? { y: '100%' } : { opacity: 0, scale: 0.97 }}
                animate={mobile ? { y: 0 } : { opacity: 1, scale: 1 }}
                exit={mobile ? { y: '100%' } : { opacity: 0, scale: 0.98 }}
                transition={{ duration: mobile ? 0.26 : 0.2, ease: [0.22, 1, 0.36, 1] }}
              >
                {mobile && <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-line-strong" aria-hidden />}
                <div className="flex items-start gap-3 border-b border-line px-5 py-4">
                  {icon && (
                    <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-fg">
                      {icon}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <D.Title className="text-[15px] font-semibold tracking-tight">{title}</D.Title>
                    {description ? (
                      <D.Description className="mt-0.5 text-[12.5px] text-fg-muted">{description}</D.Description>
                    ) : (
                      <D.Description className="sr-only">{typeof title === 'string' ? title : ''}</D.Description>
                    )}
                  </div>
                  {!hideClose && (
                    <D.Close
                      aria-label="Fermer"
                      className="-mr-1 flex size-7 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-hover hover:text-fg"
                    >
                      <X className="size-4" />
                    </D.Close>
                  )}
                </div>
                <div className={cn('mz-scroll min-h-0 flex-1 overflow-y-auto px-5 py-4', bodyClassName)}>{children}</div>
                {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line bg-subtle px-4 py-3 sm:px-5">{footer}</div>}
              </motion.div>
            </D.Content>
          </D.Portal>
        )}
      </AnimatePresence>
    </D.Root>
  );
}
