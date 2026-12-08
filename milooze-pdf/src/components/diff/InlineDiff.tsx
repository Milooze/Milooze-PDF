import { diffWordsWithSpace } from 'diff';
import { useMemo } from 'react';

/** Différence mot à mot entre deux textes (ajouts en vert, suppressions barrées en rouge). */
export function InlineDiff({ before, after, className }: { before: string; after: string; className?: string }) {
  const parts = useMemo(() => diffWordsWithSpace(before, after), [before, after]);
  return (
    <p className={className}>
      {parts.map((p, i) =>
        p.added ? (
          <ins key={i} className="rounded-[2px] bg-success/20 text-success no-underline decoration-success/40">
            {p.value}
          </ins>
        ) : p.removed ? (
          <del key={i} className="rounded-[2px] bg-danger/15 text-danger/90 decoration-danger/60">
            {p.value}
          </del>
        ) : (
          <span key={i}>{p.value}</span>
        ),
      )}
    </p>
  );
}
