import { Check, ChevronRight, Loader2, Sparkles, Square, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { TextArea } from '@/components/ui/Field';
import { Section } from '@/components/ui/Section';
import { modelInfo } from '@/ai/models';
import { acceptAll, acceptProposal, rejectAll, rejectProposal, reviewDocument, stopDocumentReview, useAiStore, type Proposal } from '@/state/aiStore';
import { useDoc } from '@/state/documentStore';
import { useSettings } from '@/state/settingsStore';
import { useUiStore } from '@/state/uiStore';
import { changeExcerpt } from '@/lib/changeExcerpt';
import { cn } from '@/lib/cn';

const short = (s: string, n = 90) => {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > n ? `${flat.slice(0, n - 1)}…` : flat;
};

/**
 * Relecture de tout le document par Claude : une consigne facultative, un
 * bouton, la progression page par page, puis le rapport des corrections
 * proposées (avant / après, raison), à valider une par une ou en bloc.
 */
export function DocumentReviewSection() {
  const doc = useDoc();
  const review = useAiStore((s) => s.docReview);
  const proposals = useAiStore((s) => s.proposals);
  const model = useSettings((s) => modelInfo(s.aiModel, s.aiModels).label);
  const apiKey = useSettings((s) => s.apiKey);
  const [instruction, setInstruction] = useState('');
  const order = useMemo(() => new Map((doc?.pages ?? []).map((p, i) => [p.id, i])), [doc]);
  const groups = useMemo(() => {
    const ready = proposals.filter((p) => p.status === 'ready' && order.has(p.pageId));
    const byPage = new Map<string, Proposal[]>();
    for (const p of ready) byPage.set(p.pageId, [...(byPage.get(p.pageId) ?? []), p]);
    return [...byPage.entries()].sort((a, b) => order.get(a[0])! - order.get(b[0])!);
  }, [proposals, order]);
  if (!doc) return null;
  const running = !!review?.running;
  const count = groups.reduce((n, [, l]) => n + l.length, 0);
  const show = (p: Proposal) => {
    useAiStore.getState().setActive(p.id);
    useUiStore.getState().scrollToPage(p.pageId, p.target.kind === 'element' ? p.target.elementId : undefined);
  };

  return (
    <Section title="Révision IA du document" icon={<Sparkles className="size-3.5 text-violet" />}>
      <p className="text-[11.5px] leading-snug text-fg-muted">
        Claude relit toutes les pages, l’une après l’autre. Les corrections proposées s’affichent ci-dessous et sur les pages ; rien n’est modifié sans votre accord.
      </p>
      {!running && (
        <TextArea
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => e.stopPropagation()}
          placeholder="Consigne (facultatif) : par défaut, orthographe, grammaire et tics d’IA"
          rows={2}
        />
      )}
      {running ? (
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-[12px] text-fg">
            <Loader2 className="size-3.5 animate-spin text-violet" />
            {review!.total ? `Page ${Math.min(review!.done + 1, review!.total)} sur ${review!.total}` : 'Préparation des pages…'}
            {review!.proposals > 0 && <span className="text-fg-subtle">· {review!.proposals} proposition{review!.proposals > 1 ? 's' : ''}</span>}
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-line">
            <div className="h-full rounded-full bg-violet transition-[width] duration-300" style={{ width: `${Math.round((review!.done / Math.max(1, review!.total)) * 100)}%` }} />
          </div>
          <Button size="sm" variant="secondary" className="w-full" icon={<Square className="size-3" />} onClick={stopDocumentReview}>
            Arrêter la relecture
          </Button>
        </div>
      ) : (
        <Button
          size="sm"
          variant="primary"
          className="w-full"
          icon={<Sparkles className="size-3.5" />}
          onClick={() => void reviewDocument(instruction.trim() || undefined)}
          title={apiKey ? `Modèle : ${model}` : 'Clé API requise'}
        >
          Réviser tout le document ({doc.pages.length} page{doc.pages.length > 1 ? 's' : ''})
        </Button>
      )}

      {review && !running && review.finishedAt && (
        <p className="text-[11px] text-fg-subtle">
          Dernière relecture : {review.done}/{review.total} pages{review.stopped ? ' (interrompue)' : ''}, {review.proposals} proposition{review.proposals > 1 ? 's' : ''}
          {review.failed ? `, ${review.failed} erreur${review.failed > 1 ? 's' : ''}` : ''}.
        </p>
      )}

      {count > 0 && (
        <div className="space-y-2 pt-1">
          <p className="text-[12px] font-medium text-fg">
            {count} correction{count > 1 ? 's' : ''} à valider
          </p>
          <div className="flex items-center gap-1.5">
            <Button size="xs" variant="primary" icon={<Check className="size-3" />} onClick={() => void acceptAll()}>
              Tout accepter
            </Button>
            <Button size="xs" variant="ghost" onClick={() => rejectAll()}>
              Tout rejeter
            </Button>
          </div>
          <div className="mz-scroll max-h-[340px] space-y-2 overflow-y-auto pr-0.5">
            {groups.map(([pageId, list]) => (
              <div key={pageId} className="rounded-md border border-line">
                <p className="border-b border-line bg-subtle px-2 py-1 text-[11px] font-semibold text-fg-muted">Page {order.get(pageId)! + 1}</p>
                {list.map((p) => (
                  <div key={p.id} className="group border-b border-line/60 px-2 py-1.5 last:border-b-0">
                    <button type="button" onClick={() => show(p)} className="block w-full text-left text-[11.5px] leading-snug" title="Voir sur la page">
                      {changeExcerpt(p.before, p.after).map((part, i) => (
                        <span
                          key={i}
                          className={cn(
                            part.kind === 'same' && 'text-fg-muted',
                            part.kind === 'removed' && 'rounded-[2px] bg-danger/10 text-danger line-through decoration-danger/60',
                            part.kind === 'added' && 'rounded-[2px] bg-success/15 text-success',
                          )}
                        >
                          {part.text}
                        </span>
                      ))}
                      {p.reason && <span className="mt-0.5 block text-[10.5px] text-fg-subtle italic">{short(p.reason, 120)}</span>}
                    </button>
                    <div className="mt-1 flex items-center gap-1">
                      <Button size="xs" variant="subtle" icon={<Check className="size-3" />} onClick={() => void acceptProposal(p.id)}>
                        Accepter
                      </Button>
                      <Button size="xs" variant="ghost" icon={<X className="size-3" />} onClick={() => rejectProposal(p.id)}>
                        Rejeter
                      </Button>
                      <button type="button" onClick={() => show(p)} className="ml-auto flex items-center text-[11px] text-fg-subtle hover:text-fg">
                        Voir <ChevronRight className="size-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </Section>
  );
}
