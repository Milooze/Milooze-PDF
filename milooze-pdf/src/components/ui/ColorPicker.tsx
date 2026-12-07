import { Popover as P } from 'radix-ui';
import { Pipette } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cn } from '@/lib/cn';
import { isValidHex, normalizeHex } from '@/lib/color';

const SWATCHES = [
  '#111827', '#374151', '#6B7280', '#9CA3AF', '#FFFFFF',
  '#1E3A8A', '#2563EB', '#6366F1', '#8B5CF6', '#EC4899',
  '#DC2626', '#F43F5E', '#F59E0B', '#FDE047', '#10B981',
  '#059669', '#0EA5E9', '#14B8A6', '#A3E635', '#78350F',
];

interface EyeDropperCtor {
  new (): { open(): Promise<{ sRGBHex: string }> };
}

export function ColorPicker({
  value,
  onChange,
  label,
  className,
  swatches = SWATCHES,
}: {
  value: string;
  onChange: (hex: string) => void;
  label?: string;
  className?: string;
  swatches?: string[];
}) {
  const [draft, setDraft] = useState(value.toUpperCase());
  useEffect(() => setDraft(value.toUpperCase()), [value]);
  const EyeDropper = (window as unknown as { EyeDropper?: EyeDropperCtor }).EyeDropper;
  const commit = (hex: string) => {
    if (isValidHex(hex)) onChange(normalizeHex(hex).toUpperCase());
    else setDraft(value.toUpperCase());
  };
  return (
    <P.Root>
      <P.Trigger asChild>
        <button
          type="button"
          aria-label={label ?? 'Couleur'}
          className={cn(
            'flex h-7 w-full items-center gap-2 rounded-md border border-line bg-subtle px-1.5 text-[12.5px] text-fg transition-colors hover:border-line-strong',
            className,
          )}
        >
          <span className="size-4 shrink-0 rounded-[4px] ring-1 ring-black/15 ring-inset" style={{ background: value }} />
          <span className="font-mono text-[11.5px] tracking-tight text-fg-muted">{value.toUpperCase()}</span>
        </button>
      </P.Trigger>
      <P.Portal>
        <P.Content
          side="left"
          align="start"
          sideOffset={8}
          collisionPadding={8}
          className="mz-pop z-[95] w-[212px] rounded-lg bg-elevated p-3 data-[state=open]:animate-[mz-menu-in_150ms_var(--ease-out-soft)]"
        >
          <div className="grid grid-cols-5 gap-1.5">
            {swatches.map((s) => (
              <button
                key={s}
                type="button"
                title={s}
                onClick={() => onChange(s)}
                className={cn(
                  'size-[30px] rounded-md ring-1 ring-black/15 ring-inset transition-transform hover:scale-110',
                  s.toUpperCase() === value.toUpperCase() && 'outline-2 outline-offset-2 outline-accent',
                )}
                style={{ background: s }}
              />
            ))}
          </div>
          <div className="mt-3 flex items-center gap-1.5">
            <label className="relative size-7 shrink-0 cursor-pointer overflow-hidden rounded-md ring-1 ring-line" style={{ background: value }}>
              <input
                type="color"
                value={normalizeHex(value)}
                onChange={(e) => onChange(e.target.value.toUpperCase())}
                className="absolute inset-0 cursor-pointer opacity-0"
                aria-label="Couleur personnalisée"
              />
            </label>
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={(e) => commit(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && commit(e.currentTarget.value)}
              className="h-7 min-w-0 flex-1 rounded-md border border-line bg-subtle px-2 font-mono text-[12px] text-fg outline-none focus:border-accent/60"
              spellCheck={false}
            />
            {EyeDropper && (
              <button
                type="button"
                title="Pipette"
                onClick={async () => {
                  try {
                    const res = await new EyeDropper().open();
                    onChange(res.sRGBHex.toUpperCase());
                  } catch {
                    /* sélection annulée */
                  }
                }}
                className="flex size-7 shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-hover hover:text-fg"
              >
                <Pipette className="size-3.5" />
              </button>
            )}
          </div>
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}
