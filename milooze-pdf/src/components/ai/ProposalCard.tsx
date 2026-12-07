import { diffWordsWithSpace } from 'diff';
import { Check, Loader2, Sparkles, Square, X } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { modelInfo } from '@/ai/models';
import { cn } from '@/lib/cn';
import { acceptProposal, rejectProposal, type Proposal } from '@/state/aiStore';
import { useSettings } from '@/state/settingsStore';

/** Ancien / Nouveau : mots supprimés barrés d'un côté, mots ajoutés de l'autre. */
export function OldNewDiff({ before, after, streaming, className }: { before: string; after: string; streaming?: boolean; className?: string }) {
  const parts = useMemo(() => (streaming ? null : diffWordsWithSpace(before, after)), [before, after, streaming]);
  const row = 'grid grid-cols-[4.2rem_1fr] items-baseline gap-2 px-2.5 py-1.5';
  const tag = 'text-[9.5px] font-semibold tracking-[0.08em] uppercase';
  return (
    <div className={cn('mz-scroll max-h-[40vh] divide-y divide-line overflow-y-auto text-[12.5px] leading-relaxed', className)}>
      <div className={row}>
        <span className={cn(tag, 'text-danger/90')}>Ancien</span>
        <p className="min-w-0 whitespace-pre-wrap text-fg-muted">
          {parts
            ? parts.map((p, i) =>
                p.added ? null : p.removed ? (
                  <del key={i} className="rounded-[2px] bg-danger/15 text-danger decoration-danger/60">
                    {p.value}
                  </del>
                ) : (
                  <span key={i}>{p.value}</span>
                ),
              )
            : before}
        </p>
      </div>
      <div className={row}>
        <span className={cn(tag, 'text-success')}>Nouveau</span>
        <p className="min-w-0 whitespace-pre-wrap text-fg">
          {parts
            ? parts.map((p, i) =>
                p.removed ? null : p.added ? (
                  <ins key={i} className="rounded-[2px] bg-success/20 text-success no-underline">
                    {p.value}
                  </ins>
                ) : (
                  <span key={i}>{p.value}</span>
                ),
              )
            : (
              <>
                {after}
                <span className="ml-0.5 inline-block h-3.5 w-[2px] translate-y-0.5 animate-pulse bg-accent" />
              </>
            )}
        </p>
      </div>
    </div>
  );
}

/**
 * Proposition de Claude : mini-diff « Ancien / Nouveau » et validation en un
 * clic (ou un tap). Entrée : accepter, Échap : rejeter.
 */
export function ProposalCard({
  proposal,
  autoFocus,
  className,
  onDone,
}: {
  proposal: Proposal;
  autoFocus?: boolean;
  className?: string;
  onDone?: () => void;
}) {
  const catalog = useSettings((s) => s.aiModels);
  const acceptRef = useRef<HTMLButtonElement>(null);
  const streaming = proposal.status === 'streaming';
  const model = modelInfo(proposal.model, catalog).label;

  useEffect(() => {
    if (!autoFocus || streaming) return;
    // Ne vole pas le focus d'un champ en cours de saisie.
    const active = document.activeElement;
    if (active && active !== document.body && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return;
    acceptRef.current?.focus({ preventScroll: true });
  }, [autoFocus, streaming]);

  const accept = async () => {
    if (await acceptProposal(proposal.id)) onDone?.();
  };
  const reject = () => {
    rejectProposal(proposal.id);
    onDone?.();
  };

  return (
    <div
      data-page-ignore
      role="dialog"
      aria-label="Proposition de Claude"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          reject();
        }
      }}
      className={cn('overflow-hidden rounded-lg border border-violet/35 bg-panel text-left shadow-xl shadow-black/25', className)}
    >
      <div className="flex items-center gap-1.5 border-b border-line bg-violet/10 px-2.5 py-1.5">
        {streaming ? <Loader2 className="size-3.5 shrink-0 animate-spin text-violet" /> : <Sparkles className="size-3.5 shrink-0 text-violet" />}
        <span className="shrink-0 text-[11.5px] font-semibold text-fg">{model}</span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-fg-subtle" title={proposal.reason || proposal.instruction}>
          {streaming ? 'rédige…' : proposal.reason || proposal.instruction}
        </span>
      </div>
      <OldNewDiff before={proposal.before} after={proposal.after} streaming={streaming} />
      <div className="flex gap-1.5 border-t border-line p-1.5">
        {streaming ? (
          <button
            type="button"
            onClick={reject}
            className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-md bg-subtle text-[12.5px] font-medium text-fg-muted hover:bg-hover hover:text-fg sm:h-7"
          >
            <Square className="size-3" /> Arrêter
          </button>
        ) : (
          <>
            <button
              ref={acceptRef}
              type="button"
              onClick={() => void accept()}
              className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-md bg-success text-[12.5px] font-semibold text-white outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-success/50 sm:h-7"
            >
              <Check className="size-3.5" strokeWidth={2.5} /> Accepter
            </button>
            <button
              type="button"
              onClick={reject}
              className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-md bg-subtle text-[12.5px] font-medium text-fg-muted outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-accent/40 sm:h-7"
            >
              <X className="size-3.5" /> Rejeter
            </button>
          </>
        )}
      </div>
    </div>
  );
}
