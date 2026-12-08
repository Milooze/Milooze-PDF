import { MessageSquareText, PencilLine } from 'lucide-react';
import { cn } from '@/lib/cn';
import type { PageModel, PageStatus } from '@/state/types';

export const STATUS_META: Record<PageStatus, { label: string; color: string }> = {
  draft: { label: 'Brouillon', color: '#64748B' },
  review: { label: 'À réviser', color: '#F59E0B' },
  approved: { label: 'Approuvée', color: '#10B981' },
};

export function pageCounts(page: PageModel) {
  let notes = 0;
  let openNotes = 0;
  let edits = 0;
  let marks = 0;
  for (const el of page.elements) {
    if (el.type === 'note') {
      notes++;
      if (!el.resolved) openNotes++;
    } else if (el.type === 'text') edits++;
    else marks++;
  }
  return { notes, openNotes, edits, marks };
}

export function StatusDot({ status, className }: { status: PageStatus; className?: string }) {
  return (
    <span
      title={STATUS_META[status].label}
      className={cn('inline-block size-2 shrink-0 rounded-full ring-2 ring-panel', className)}
      style={{ background: STATUS_META[status].color }}
    />
  );
}

export function PageBadges({ page, compact }: { page: PageModel; compact?: boolean }) {
  const c = pageCounts(page);
  return (
    <div className="flex items-center gap-1.5">
      {c.edits > 0 && (
        <span title={`${c.edits} bloc(s) de texte modifié(s)`} className="flex items-center gap-0.5 rounded bg-accent-soft px-1 text-[10px] font-semibold text-accent-fg tabular-nums">
          <PencilLine className="size-2.5" />
          {c.edits}
        </span>
      )}
      {c.notes > 0 && (
        <span
          title={`${c.notes} note(s), ${c.openNotes} ouverte(s)`}
          className={cn(
            'flex items-center gap-0.5 rounded px-1 text-[10px] font-semibold tabular-nums',
            c.openNotes ? 'bg-warning/15 text-warning' : 'bg-success/15 text-success',
          )}
        >
          <MessageSquareText className="size-2.5" />
          {c.notes}
        </span>
      )}
      {!compact && <StatusDot status={page.status} />}
    </div>
  );
}
