import { ChevronDown } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export function Section({
  title,
  children,
  actions,
  defaultOpen = true,
  className,
  icon,
}: {
  title: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  icon?: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className={cn('border-b border-line', className)}>
      <div className="flex h-9 items-center gap-1 pr-2 pl-3">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left text-[11.5px] font-semibold tracking-wide text-fg-muted uppercase hover:text-fg"
          aria-expanded={open}
        >
          {icon && <span className="text-fg-subtle">{icon}</span>}
          <span className="truncate">{title}</span>
          <ChevronDown className={cn('size-3.5 text-fg-subtle transition-transform duration-200', !open && '-rotate-90')} />
        </button>
        {actions}
      </div>
      {open && <div className="space-y-3 px-3 pb-3.5">{children}</div>}
    </section>
  );
}

export function Row({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('grid grid-cols-2 gap-2', className)}>{children}</div>;
}

export function Skeleton({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return <div className={cn('mz-skeleton rounded-md', className)} style={style} />;
}

export function EmptyHint({ icon, title, children }: { icon?: ReactNode; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-10 text-center">
      {icon && <div className="mb-3 flex size-10 items-center justify-center rounded-xl bg-subtle text-fg-subtle ring-1 ring-line">{icon}</div>}
      <p className="text-[13px] font-medium text-fg">{title}</p>
      {children && <p className="mt-1 text-[12px] leading-relaxed text-fg-muted">{children}</p>}
    </div>
  );
}
