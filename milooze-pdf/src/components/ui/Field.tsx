import { Slider as S, Switch as Sw } from 'radix-ui';
import { ChevronDown } from 'lucide-react';
import {
  forwardRef,
  useEffect,
  useRef,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { cn } from '@/lib/cn';

export function Label({ children, hint, className }: { children: ReactNode; hint?: ReactNode; className?: string }) {
  return (
    <div className={cn('mb-1.5 flex items-center justify-between gap-2', className)}>
      <span className="text-[11.5px] font-medium text-fg-muted">{children}</span>
      {hint && <span className="text-[11px] text-fg-subtle">{hint}</span>}
    </div>
  );
}

const inputCls =
  'h-7 w-full rounded-md border border-line bg-subtle px-2 text-[12.5px] text-fg placeholder:text-fg-subtle transition-colors outline-none hover:border-line-strong focus:border-accent/60 focus:bg-transparent focus:ring-2 focus:ring-accent/20 disabled:opacity-50';

export const TextInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function TextInput(
  { className, ...rest },
  ref,
) {
  return <input ref={ref} className={cn(inputCls, className)} {...rest} />;
});

export const TextArea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function TextArea(
  { className, ...rest },
  ref,
) {
  return (
    <textarea
      ref={ref}
      className={cn(inputCls, 'mz-scroll h-auto min-h-[64px] resize-y py-1.5 leading-relaxed', className)}
      {...rest}
    />
  );
});

/**
 * Champ numérique : saisie libre validée à la perte de focus / Entrée,
 * flèches haut/bas (Maj = ×10), glisser l'étiquette pour faire varier.
 */
export function NumberField({
  value,
  onChange,
  min = -Infinity,
  max = Infinity,
  step = 1,
  precision = 1,
  unit,
  label,
  className,
  disabled,
  onCommit,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  precision?: number;
  unit?: string;
  label?: ReactNode;
  className?: string;
  disabled?: boolean;
  onCommit?: () => void;
}) {
  const fmt = (v: number) => {
    const f = 10 ** precision;
    return String(Math.round(v * f) / f).replace('.', ',');
  };
  const [draft, setDraft] = useState(fmt(value));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setDraft(fmt(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  const commit = (text: string) => {
    const parsed = parseFloat(text.replace(',', '.').replace(/[^\d.+-]/g, ''));
    if (Number.isFinite(parsed)) {
      const v = clamp(parsed);
      if (v !== value) onChange(v);
      setDraft(fmt(v));
    } else setDraft(fmt(value));
    onCommit?.();
  };
  const scrub = (e: React.PointerEvent) => {
    if (disabled) return;
    e.preventDefault();
    const startX = e.clientX;
    const start = value;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const delta = Math.round((ev.clientX - startX) / 3) * step * (ev.shiftKey ? 10 : 1);
      onChange(clamp(Math.round((start + delta) * 10 ** precision) / 10 ** precision));
    };
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      onCommit?.();
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
  };
  return (
    <div
      className={cn(
        'group flex h-7 items-center rounded-md border border-line bg-subtle text-[12.5px] transition-colors hover:border-line-strong focus-within:border-accent/60 focus-within:ring-2 focus-within:ring-accent/20',
        disabled && 'opacity-50',
        className,
      )}
    >
      {label && (
        <span
          onPointerDown={scrub}
          className="flex h-full min-w-6 cursor-ew-resize items-center justify-center pl-2 text-[11px] font-medium text-fg-subtle select-none"
        >
          {label}
        </span>
      )}
      <input
        type="text"
        inputMode="decimal"
        disabled={disabled}
        value={draft}
        onFocus={(e) => {
          focused.current = true;
          e.currentTarget.select();
        }}
        onBlur={(e) => {
          focused.current = false;
          commit(e.currentTarget.value);
        }}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            commit(e.currentTarget.value);
            e.currentTarget.blur();
          } else if (e.key === 'Escape') {
            setDraft(fmt(value));
            e.currentTarget.blur();
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const dir = e.key === 'ArrowUp' ? 1 : -1;
            const v = clamp(Math.round((value + dir * step * (e.shiftKey ? 10 : 1)) * 10 ** precision) / 10 ** precision);
            onChange(v);
            setDraft(fmt(v));
          }
        }}
        className="h-full w-full min-w-0 bg-transparent px-2 text-fg tabular-nums outline-none"
      />
      {unit && <span className="pr-2 text-[11px] text-fg-subtle select-none">{unit}</span>}
    </div>
  );
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className={cn('relative', className)}>
      <select className={cn(inputCls, 'appearance-none pr-7')} {...rest}>
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute top-1/2 right-2 size-3.5 -translate-y-1/2 text-fg-subtle" />
    </div>
  );
}

export function Switch({
  checked,
  onCheckedChange,
  label,
  description,
  disabled,
  ariaLabel,
}: {
  checked: boolean;
  onCheckedChange: (v: boolean) => void;
  label?: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const control = (
    <Sw.Root
      aria-label={ariaLabel}
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      className="relative h-[18px] w-[30px] shrink-0 rounded-full bg-line-strong transition-colors duration-150 data-[state=checked]:bg-accent disabled:opacity-50"
    >
      <Sw.Thumb className="block size-[14px] translate-x-[2px] rounded-full bg-white shadow-sm transition-transform duration-150 ease-out data-[state=checked]:translate-x-[14px]" />
    </Sw.Root>
  );
  if (!label) return control;
  return (
    <label className={cn('flex cursor-pointer items-start justify-between gap-3 py-1', disabled && 'cursor-not-allowed')}>
      <span className="min-w-0">
        <span className="block text-[12.5px] text-fg">{label}</span>
        {description && <span className="mt-0.5 block text-[11.5px] leading-snug text-fg-subtle">{description}</span>}
      </span>
      <span className="pt-0.5">{control}</span>
    </label>
  );
}

export function Slider({
  value,
  onChange,
  min,
  max,
  step = 1,
  className,
  onCommit,
  ariaLabel,
}: {
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  className?: string;
  onCommit?: () => void;
  ariaLabel?: string;
}) {
  return (
    <S.Root
      className={cn('relative flex h-5 w-full touch-none items-center select-none', className)}
      value={[value]}
      min={min}
      max={max}
      step={step}
      onValueChange={(v) => onChange(v[0])}
      onValueCommit={() => onCommit?.()}
    >
      <S.Track className="relative h-1 grow overflow-hidden rounded-full bg-line-strong">
        <S.Range className="absolute h-full bg-accent" />
      </S.Track>
      <S.Thumb
        aria-label={ariaLabel}
        className="block size-3.5 rounded-full border border-black/10 bg-white shadow transition-transform hover:scale-110 focus-visible:ring-4 focus-visible:ring-accent/30 focus-visible:outline-none"
      />
    </S.Root>
  );
}

export function Segmented<T extends string | number>({
  value,
  onChange,
  options,
  className,
  size = 'sm',
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode; title?: string }[];
  className?: string;
  size?: 'sm' | 'md';
}) {
  return (
    <div role="radiogroup" className={cn('flex rounded-md border border-line bg-subtle p-0.5', className)}>
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={cn(
            'flex flex-1 items-center justify-center gap-1.5 rounded-[5px] px-2 font-medium text-fg-muted transition-colors duration-150',
            size === 'sm' ? 'h-6 text-[12px]' : 'h-7 text-[12.5px]',
            o.value === value ? 'bg-elevated text-fg shadow-[0_1px_2px_rgb(0_0_0/0.2)] ring-1 ring-line' : 'hover:text-fg',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
