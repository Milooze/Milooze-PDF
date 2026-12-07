import { cn } from '@/lib/cn';
import { formatShortcut } from '@/lib/platform';

export function Kbd({ keys, className }: { keys: string; className?: string }) {
  return (
    <kbd
      className={cn(
        'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[4px] border border-line bg-subtle px-1 font-sans text-[10.5px] font-medium leading-none text-fg-muted',
        className,
      )}
    >
      {formatShortcut(keys)}
    </kbd>
  );
}
