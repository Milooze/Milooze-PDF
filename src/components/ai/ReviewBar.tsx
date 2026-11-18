import { Check, ChevronLeft, ChevronRight, Loader2, Sparkles, Square, X } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, useMemo } from 'react';
import { acceptAll, cancelPageReview, pruneProposals, rejectAll, stopDocumentReview, useAiStore } from '@/state/aiStore';
import { useDoc } from '@/state/documentStore';
import { useUiStore } from '@/state/uiStore';

/**
 * Barre de revue IA : propositions en attente dans le document, navigation
 * de l'une à l'autre, validation ou rejet groupés, revues de page en cours.
 */
export function ReviewBar() {
  const doc = useDoc();
  const proposals = useAiStore((s) => s.proposals);
  const activeId = useAiStore((s) => s.activeId);
  const reviews = useAiStore((s) => s.reviews);
  const docReview = useAiStore((s) => s.docReview);
  const running = Object.entries(reviews);

  // Les cibles disparues (annulation, suppression de page) sont retirées.
  useEffect(() => pruneProposals(), [doc]);

  const ordered = useMemo(() => {
    const order = new Map((doc?.pages ?? []).map((p, i) => [p.id, i]));
    return [...proposals]
      .filter((p) => order.has(p.pageId))
      .sort((a, b) => order.get(a.pageId)! - order.get(b.pageId)! || a.createdAt - b.createdAt);
  }, [proposals, doc]);
  const ready = ordered.filter((p) => p.status === 'ready');
  const index = ordered.findIndex((p) => p.id === activeId);

  const go = (delta: number) => {
    if (!ordered.length) return;
    const next = ordered[(index + delta + ordered.length) % ordered.length];
    useAiStore.getState().setActive(next.id);
    const elementId = next.target.kind === 'element' ? next.target.elementId : undefined;
    useUiStore.getState().scrollToPage(next.pageId, elementId);
  };

  const visible = ordered.length > 0 || running.length > 0;
  const pageNo = (id: string) => (doc?.pages.findIndex((p) => p.id === id) ?? -1) + 1;

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ duration: 0.16 }}
          className="mz-glass pointer-events-auto flex max-w-[calc(100vw-24px)] items-center gap-1 rounded-full border border-violet/30 px-1.5 py-1 shadow-lg shadow-black/20"
          data-page-ignore
        >
          {running.length > 0 ? (
            <>
              <Loader2 className="ml-1.5 size-3.5 shrink-0 animate-spin text-violet" />
              <span className="px-1 text-[12px] font-medium whitespace-nowrap text-fg">
                Claude relit la page {running.map(([id]) => pageNo(id)).join(', ')}
                {docReview?.running ? (
                  <span className="text-fg-subtle">
                    {' '}
                    · {docReview.done + 1}/{docReview.total}
                    {docReview.proposals ? ` · ${docReview.proposals} proposition${docReview.proposals > 1 ? 's' : ''}` : ''}
                  </span>
                ) : (
                  <span className="text-fg-subtle"> · {running[0][1].received > 0 ? 'rédaction des corrections' : 'analyse'}</span>
                )}
              </span>
              <button
                type="button"
                onClick={() => (docReview?.running ? stopDocumentReview() : running.forEach(([id]) => cancelPageReview(id)))}
                className="flex h-7 items-center gap-1 rounded-full px-2.5 text-[12px] text-fg-muted hover:bg-hover hover:text-fg"
              >
                <Square className="size-3" /> Arrêter
              </button>
            </>
          ) : (
            <>
              <Sparkles className="ml-1.5 size-3.5 shrink-0 text-violet" />
              <span className="px-1 text-[12px] font-medium whitespace-nowrap text-fg">
                {ordered.length} proposition{ordered.length > 1 ? 's' : ''}
                <span className="hidden text-fg-subtle sm:inline"> de Claude</span>
              </span>
              <button type="button" aria-label="Proposition précédente" onClick={() => go(-1)} className="flex size-8 items-center justify-center rounded-full text-fg-muted hover:bg-hover hover:text-fg sm:size-7">
                <ChevronLeft className="size-4" />
              </button>
              <span className="min-w-[2.2rem] text-center text-[11px] text-fg-subtle tabular-nums">{index >= 0 ? `${index + 1}/${ordered.length}` : '–'}</span>
              <button type="button" aria-label="Proposition suivante" onClick={() => go(1)} className="flex size-8 items-center justify-center rounded-full text-fg-muted hover:bg-hover hover:text-fg sm:size-7">
                <ChevronRight className="size-4" />
              </button>
              <button
                type="button"
                disabled={!ready.length}
                onClick={() => void acceptAll()}
                className="flex h-8 items-center gap-1 rounded-full bg-success px-3 text-[12px] font-semibold text-white hover:brightness-110 disabled:opacity-40 sm:h-7"
              >
                <Check className="size-3.5" strokeWidth={2.5} /> <span className="hidden sm:inline">Tout accepter</span>
              </button>
              <button
                type="button"
                onClick={() => rejectAll()}
                className="flex h-8 items-center gap-1 rounded-full px-2.5 text-[12px] text-fg-muted hover:bg-hover hover:text-fg sm:h-7"
              >
                <X className="size-3.5" /> <span className="hidden sm:inline">Tout rejeter</span>
              </button>
            </>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
