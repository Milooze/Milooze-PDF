import { DropdownMenu as D } from 'radix-ui';
import { Check, ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Kbd } from './Kbd';

export const Menu = D.Root;
export const MenuTrigger = D.Trigger;
export const MenuSub = D.Sub;

const contentCls =
  'mz-pop z-[90] min-w-[200px] overflow-hidden rounded-lg bg-elevated p-1 text-[13px] text-fg data-[side=bottom]:origin-top data-[state=open]:animate-[mz-menu-in_150ms_var(--ease-out-soft)]';

export function MenuContent({
  children,
  align = 'start',
  side = 'bottom',
  className,
  sideOffset = 6,
}: {
  children: ReactNode;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'bottom' | 'left' | 'right';
  className?: string;
  sideOffset?: number;
}) {
  return (
    <D.Portal>
      <D.Content align={align} side={side} sideOffset={sideOffset} collisionPadding={8} className={cn(contentCls, className)}>
        {children}
      </D.Content>
    </D.Portal>
  );
}

const itemCls =
  'relative flex h-8 cursor-default select-none items-center gap-2.5 rounded-md px-2 outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-40 data-[highlighted]:bg-hover';

export function MenuItem({
  icon,
  children,
  shortcut,
  onSelect,
  disabled,
  danger,
  hint,
}: {
  icon?: ReactNode;
  children: ReactNode;
  shortcut?: string;
  onSelect?: () => void;
  disabled?: boolean;
  danger?: boolean;
  hint?: string;
}) {
  return (
    <D.Item className={cn(itemCls, danger && 'text-danger')} onSelect={onSelect} disabled={disabled}>
      <span className={cn('flex size-4 items-center justify-center text-fg-muted', danger && 'text-danger')}>{icon}</span>
      <span className="flex-1 truncate">{children}</span>
      {hint && <span className="text-xs text-fg-subtle">{hint}</span>}
      {shortcut && <Kbd keys={shortcut} />}
    </D.Item>
  );
}

export function MenuCheckItem({
  checked,
  onCheckedChange,
  children,
  icon,
}: {
  checked: boolean;
  onCheckedChange: (v: boolean) => void;
  children: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <D.CheckboxItem className={itemCls} checked={checked} onCheckedChange={onCheckedChange} onSelect={(e) => e.preventDefault()}>
      <span className="flex size-4 items-center justify-center text-fg-muted">{icon}</span>
      <span className="flex-1">{children}</span>
      <D.ItemIndicator>
        <Check className="size-3.5 text-accent-fg" />
      </D.ItemIndicator>
    </D.CheckboxItem>
  );
}

export function MenuSeparator() {
  return <D.Separator className="-mx-1 my-1 h-px bg-line" />;
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <D.Label className="px-2 pt-1.5 pb-1 text-[11px] font-medium tracking-wide text-fg-subtle uppercase">{children}</D.Label>;
}

export function MenuSubTrigger({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <D.SubTrigger className={itemCls}>
      <span className="flex size-4 items-center justify-center text-fg-muted">{icon}</span>
      <span className="flex-1">{children}</span>
      <ChevronRight className="size-3.5 text-fg-subtle" />
    </D.SubTrigger>
  );
}

export function MenuSubContent({ children }: { children: ReactNode }) {
  return (
    <D.Portal>
      <D.SubContent sideOffset={4} collisionPadding={8} className={contentCls}>
        {children}
      </D.SubContent>
    </D.Portal>
  );
}
