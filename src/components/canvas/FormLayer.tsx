import { memo, useState } from 'react';
import { displayFontSize, formKey, type FormWidget } from '@/engine/forms';
import { usePageForms } from '@/hooks/usePageForms';
import { cn } from '@/lib/cn';
import { useDocStore } from '@/state/documentStore';
import { setFormValue } from '@/state/formActions';
import type { FormFieldValue, PageModel } from '@/state/types';
import { useUiStore } from '@/state/uiStore';

/** Fond d'un champ en attente de saisie (comme les lecteurs PDF) ; opaque une fois modifié. */
const HINT = 'rgb(199 210 254 / 0.38)';
const EDITED = '#EEF2FF';

/**
 * Champs de formulaire remplissables, posés sur la page à l'endroit de leurs
 * widgets. Tant qu'un champ n'est pas modifié, le rendu du PDF reste visible
 * dessous (fond bleuté transparent) ; modifié ou en cours de saisie, le champ
 * affiche sa nouvelle valeur sur fond opaque, comme elle sera exportée.
 */
export const FormLayer = memo(function FormLayer({ page }: { page: PageModel }) {
  const widgets = usePageForms(page.source);
  const values = useDocStore((s) => s.history?.present.formValues);
  const tool = useUiStore((s) => s.tool);
  const highlight = useUiStore((s) => s.showFormFields);
  const [focused, setFocused] = useState<string | null>(null);
  if (!widgets.length || !page.source) return null;
  const sourceId = page.source.sourceId;
  const interactive = tool === 'select' || tool === 'text';

  return (
    <div data-page-ignore className="absolute inset-0" style={{ pointerEvents: 'none' }}>
      {widgets.map((w) => {
        const key = formKey(sourceId, w.fieldName);
        const edited = values !== undefined && key in values;
        const value = edited ? values![key] : w.value;
        const active = edited || focused === w.id;
        const set = (v: FormFieldValue) => setFormValue(sourceId, w.fieldName, v, w.value);
        return (
          <Field
            key={w.id}
            w={w}
            value={value}
            active={active}
            highlight={highlight}
            interactive={interactive && !w.readOnly}
            onChange={set}
            onFocus={() => setFocused(w.id)}
            onBlur={() => setFocused((f) => (f === w.id ? null : f))}
          />
        );
      })}
    </div>
  );
});

function Field({
  w,
  value,
  active,
  highlight,
  interactive,
  onChange,
  onFocus,
  onBlur,
}: {
  w: FormWidget;
  value: FormFieldValue;
  active: boolean;
  highlight: boolean;
  interactive: boolean;
  onChange: (v: FormFieldValue) => void;
  onFocus: () => void;
  onBlur: () => void;
}) {
  const box: React.CSSProperties = {
    position: 'absolute',
    left: w.rect.x,
    top: w.rect.y,
    width: w.rect.w,
    height: w.rect.h,
    pointerEvents: interactive ? 'auto' : 'none',
    background: active ? EDITED : highlight && !w.readOnly ? HINT : 'transparent',
    borderRadius: w.kind === 'radio' ? '50%' : 1,
  };
  const label = w.fieldName.split('.').pop() ?? w.fieldName;
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  if (w.kind === 'checkbox' || w.kind === 'radio') {
    const checked = w.kind === 'checkbox' ? value === true : value === w.onValue;
    const toggle = () => onChange(w.kind === 'checkbox' ? !checked : checked ? '' : (w.onValue ?? ''));
    const mark = Math.min(w.rect.w, w.rect.h);
    return (
      <button
        type="button"
        role={w.kind === 'checkbox' ? 'checkbox' : 'radio'}
        aria-checked={checked}
        aria-label={label}
        title={label}
        disabled={!interactive}
        onPointerDown={stop}
        onClick={toggle}
        onFocus={onFocus}
        onBlur={onBlur}
        className="flex items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-accent"
        style={{ ...box, border: active ? '0.75px solid #4B5563' : undefined }}
      >
        {active && checked && (
          <span
            className="block"
            style={
              w.kind === 'radio'
                ? { width: mark * 0.5, height: mark * 0.5, borderRadius: '50%', background: w.color }
                : { fontSize: mark * 0.9, lineHeight: 1, color: w.color, fontFamily: 'sans-serif', fontWeight: 700 }
            }
          >
            {w.kind === 'checkbox' ? '✓' : null}
          </span>
        )}
      </button>
    );
  }

  const fontSize = displayFontSize(w);
  const text: React.CSSProperties = {
    ...box,
    fontSize,
    lineHeight: w.multiline ? 1.2 : `${w.rect.h}px`,
    color: active ? w.color : 'transparent',
    caretColor: w.color,
    padding: w.multiline ? '1px 2px' : '0 2px',
    textAlign: w.align,
    fontFamily: 'Helvetica, Arial, sans-serif',
    border: 'none',
    outline: 'none',
    resize: 'none',
  };
  const common = {
    'aria-label': label,
    title: label,
    disabled: !interactive,
    onPointerDown: stop,
    onKeyDown: stop,
    onFocus,
    onBlur,
    className: 'focus:ring-1 focus:ring-accent/70',
  };

  if (w.kind === 'combo' || w.kind === 'list') {
    const multiple = w.kind === 'list' && w.multiSelect;
    const current = Array.isArray(value) ? value : value ? [String(value)] : [];
    return (
      <select
        {...common}
        multiple={multiple}
        size={w.kind === 'list' ? Math.max(2, Math.floor(w.rect.h / (fontSize * 1.25))) : undefined}
        value={multiple ? current : (current[0] ?? '')}
        onChange={(e) => {
          const picked = [...e.target.selectedOptions].map((o) => o.value);
          onChange(w.kind === 'combo' ? (picked[0] ?? '') : picked);
        }}
        style={{ ...text, lineHeight: 'normal', padding: 0, color: active ? w.color : 'transparent', opacity: 1 }}
        className={cn(common.className, !active && '[&>option]:text-fg')}
      >
        {w.kind === 'combo' && !current.length && <option value="">—</option>}
        {w.options?.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  }

  return w.multiline ? (
    <textarea {...common} value={String(value)} maxLength={w.maxLen || undefined} onChange={(e) => onChange(e.target.value)} style={text} spellCheck />
  ) : (
    <input {...common} value={String(value)} maxLength={w.maxLen || undefined} onChange={(e) => onChange(e.target.value)} style={text} spellCheck={false} />
  );
}
