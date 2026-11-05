import { Sparkles } from 'lucide-react';
import { memo, useEffect, useMemo, useRef } from 'react';
import { baseToFinalRect, finalSize } from '@/engine/geometry';
import { useAiStore, type Proposal } from '@/state/aiStore';
import type { PageModel, Rect } from '@/state/types';
import { ProposalCard } from './ProposalCard';

const CARD_W = 340;

function targetRect(p: Proposal, page: PageModel): Rect | null {
  if (p.target.kind === 'block') return p.target.block.rect;
  const id = p.target.elementId;
  return page.elements.find((e) => e.id === id)?.rect ?? null;
}

/**
 * Propositions de Claude sur une page : bloc visé souligné, pastille
 * cliquable et, pour la proposition active, carte « Ancien / Nouveau » ancrée
 * sous le bloc. Coordonnées de l'espace final (rotation et recadrage compris).
 */
export const PageProposals = memo(function PageProposals({ page, scale }: { page: PageModel; scale: number }) {
  const all = useAiStore((s) => s.proposals);
  const activeId = useAiStore((s) => s.activeId);
  const setActive = useAiStore((s) => s.setActive);
  const proposals = useMemo(() => all.filter((p) => p.pageId === page.id), [all, page.id]);
  const cardRef = useRef<HTMLDivElement>(null);
  const activeHere = proposals.some((p) => p.id === activeId) ? activeId : null;

  // La proposition activée (revue de page, navigation) est amenée à l'écran.
  useEffect(() => {
    if (!activeHere) return;
    const frame = requestAnimationFrame(() => cardRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }));
    return () => cancelAnimationFrame(frame);
  }, [activeHere]);

  if (!proposals.length) return null;
  const size = finalSize(page);
  const pageW = size.w * scale;
  const pageH = size.h * scale;

  return (
    <div className="pointer-events-none absolute inset-0 z-20" data-page-ignore>
      {proposals.map((p) => {
        const r = targetRect(p, page);
        if (!r) return null;
        const f = baseToFinalRect(r, page);
        const box = { left: f.x * scale - 3, top: f.y * scale - 3, width: f.w * scale + 6, height: f.h * scale + 6 };
        const active = p.id === activeId;
        return (
          <div key={p.id}>
            <div
              className="absolute rounded-[3px] transition-colors"
              style={{
                ...box,
                outline: `1.5px ${active ? 'solid' : 'dashed'} rgb(139 92 246 / ${active ? 0.9 : 0.6})`,
                background: active ? 'rgb(139 92 246 / 0.07)' : undefined,
              }}
            />
            {!active && (
              <button
                type="button"
                data-page-ignore
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => setActive(p.id)}
                title={p.reason || 'Proposition de Claude'}
                aria-label="Afficher la proposition de Claude"
                className="pointer-events-auto absolute flex size-6 items-center justify-center rounded-full bg-violet text-white shadow-md ring-2 ring-white transition-transform hover:scale-110 active:scale-95"
                style={{ left: Math.min(pageW - 14, box.left + box.width - 10), top: Math.max(-10, box.top - 10) }}
              >
                <Sparkles className="size-3.5" />
              </button>
            )}
          </div>
        );
      })}
      {proposals.map((p) => {
        if (p.id !== activeId) return null;
        const r = targetRect(p, page);
        if (!r) return null;
        const f = baseToFinalRect(r, page);
        const width = Math.min(Math.max(CARD_W, f.w * scale), Math.max(260, pageW - 8));
        const left = Math.max(4, Math.min(f.x * scale, pageW - width - 4));
        const below = (f.y + f.h) * scale + 8;
        // Au-dessus du bloc quand la place manque en bas de page.
        const above = pageH - below < 180 && f.y * scale > 200;
        return (
          <div
            key={`card-${p.id}`}
            ref={cardRef}
            className="pointer-events-auto absolute mz-pop scroll-m-16"
            style={{ left, width, ...(above ? { bottom: pageH - f.y * scale + 8 } : { top: below }) }}
          >
            <ProposalCard proposal={p} autoFocus />
          </div>
        );
      })}
    </div>
  );
});
