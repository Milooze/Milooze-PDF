import { useEffect, useRef } from 'react';
import { deleteElements, updateElement } from '@/state/commands';
import { useDocStore } from '@/state/documentStore';
import { noteRevision } from '@/state/revisions';
import { authorName } from '@/state/settingsStore';
import { autoHeight } from '@/state/textOps';
import type { TextElement } from '@/state/types';
import { useUiStore } from '@/state/uiStore';
import { textCss } from './ElementView';

/** Édition en place d'un bloc de texte (zone de saisie aux métriques du bloc). */
export function TextEditor({ el }: { el: TextElement }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const lineHeight = el.style.fontSize * el.style.lineHeight;

  useEffect(() => {
    // Différé d'une frame : si l'éditeur naît pendant un pointerdown, le
    // mousedown natif qui suit déplacerait le focus et fermerait l'édition.
    const frame = requestAnimationFrame(() => {
      const ta = ref.current;
      if (!ta) return;
      ta.focus({ preventScroll: true });
      const len = ta.value.length;
      ta.setSelectionRange(len, len);
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [el.id]);

  useEffect(() => {
    const ta = ref.current;
    if (!ta) return;
    ta.style.height = '0px';
    ta.style.height = `${Math.max(ta.scrollHeight, lineHeight)}px`;
  }, [el.text, el.style, el.rect.w, lineHeight]);

  const finish = () => {
    const current = useDocStore.getState().history?.present.pages.flatMap((p) => p.elements).find((e) => e.id === el.id);
    useUiStore.getState().setEditingText(null);
    useDocStore.getState().seal();
    if (current && current.type === 'text' && !current.text.trim() && !current.origin) deleteElements([el.id]);
  };

  return (
    <textarea
      ref={ref}
      data-page-ignore
      value={el.text}
      spellCheck
      lang="fr"
      onChange={(e) => {
        const text = e.target.value;
        updateElement<TextElement>(
          el.id,
          (d) => {
            d.text = text;
            d.rect.h = autoHeight(text, d.style, d.rect.w);
            noteRevision(d, 'human', { author: authorName() });
          },
          'Saisie de texte',
          `type:${el.id}`,
        );
      }}
      onBlur={finish}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
          e.preventDefault();
          ref.current?.blur();
        }
      }}
      onPointerDown={(e) => e.stopPropagation()}
      className="absolute m-0 resize-none overflow-hidden border-0 bg-transparent p-0 outline-none"
      style={{
        ...textCss(el.style),
        left: el.rect.x,
        top: el.rect.y,
        width: el.rect.w,
        lineHeight: `${lineHeight}px`,
        textAlign: el.style.align,
        whiteSpace: 'pre-wrap',
        overflowWrap: 'break-word',
        caretColor: '#6366F1',
        boxShadow: '0 0 0 0.75px rgb(99 102 241 / 0.9), 0 0 0 3px rgb(99 102 241 / 0.15)',
        borderRadius: 1,
      }}
    />
  );
}
