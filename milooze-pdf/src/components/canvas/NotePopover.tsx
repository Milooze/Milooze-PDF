import { CheckCircle2, Circle, Trash2 } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/cn';
import { deleteElements, updateElement } from '@/state/commands';
import type { NoteElement } from '@/state/types';

/** Carte d'édition d'une note de révision, en espace écran (taille constante). */
export function NotePopover({ note, left, top, autoFocus }: { note: NoteElement; left: number; top: number; autoFocus: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!autoFocus) return;
    // Différé : le mousedown natif du clic qui a créé la note déplace le focus
    // après nos gestionnaires de pointeur.
    const frame = requestAnimationFrame(() => ref.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [autoFocus, note.id]);
  return (
    <div
      data-page-ignore
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="mz-pop absolute z-20 w-[248px] rounded-lg bg-elevated text-fg"
      style={{ left, top }}
    >
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <span className="size-2 rounded-full" style={{ background: note.color }} />
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium">{note.author}</span>
        <span className="text-[11px] text-fg-subtle">{formatDateTime(note.createdAt)}</span>
      </div>
      <textarea
        ref={ref}
        value={note.text}
        placeholder="Commentaire de révision…"
        onChange={(e) => {
          const text = e.target.value;
          updateElement<NoteElement>(note.id, (d) => void (d.text = text), 'Modifier la note', `note:${note.id}`);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') (e.target as HTMLTextAreaElement).blur();
        }}
        rows={4}
        className="mz-scroll block w-full resize-none bg-transparent px-3 py-2 text-[12.5px] leading-relaxed text-fg outline-none placeholder:text-fg-subtle"
      />
      <div className="flex items-center justify-between border-t border-line px-2 py-1.5">
        <button
          type="button"
          onClick={() => updateElement<NoteElement>(note.id, (d) => void (d.resolved = !d.resolved), note.resolved ? 'Rouvrir la note' : 'Résoudre la note')}
          className={cn(
            'flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] font-medium transition-colors hover:bg-hover',
            note.resolved ? 'text-success' : 'text-fg-muted',
          )}
        >
          {note.resolved ? <CheckCircle2 className="size-3.5" /> : <Circle className="size-3.5" />}
          {note.resolved ? 'Résolue' : 'Marquer résolue'}
        </button>
        <button
          type="button"
          aria-label="Supprimer la note"
          onClick={() => deleteElements([note.id])}
          className="flex size-7 items-center justify-center rounded-md text-fg-subtle hover:bg-danger/10 hover:text-danger"
        >
          <Trash2 className="size-3.5" />
        </button>
      </div>
    </div>
  );
}
