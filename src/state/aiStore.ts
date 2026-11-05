/**
 * Propositions de Claude en attente de validation. Une proposition vise un
 * bloc déjà éditable (élément texte) ou un bloc encore d'origine du PDF
 * (révision de page) ; elle n'entre dans le document qu'une fois acceptée,
 * comme une révision `ai` de la couche delta.
 */
import { create } from 'zustand';
import { PAGE_REVIEW_PROMPT } from '@/ai/models';
import { extractPageText, type TextBlock } from '@/engine/text';
import { uid } from '@/lib/id';
import { addElement, updateElement } from './commands';
import { getDoc } from './documentStore';
import { noteRevision } from './revisions';
import { authorName, useSettings } from './settingsStore';
import { autoHeight, textElementFromBlock } from './textOps';
import { toast } from './toastStore';
import type { PageModel, TextElement } from './types';
import { useUiStore } from './uiStore';

export type ProposalTarget = { kind: 'element'; elementId: string } | { kind: 'block'; block: TextBlock };

export interface Proposal {
  id: string;
  pageId: string;
  target: ProposalTarget;
  /** Texte du bloc au moment de la demande. */
  before: string;
  after: string;
  instruction: string;
  /** Raison courte donnée par Claude (révision de page). */
  reason?: string;
  model: string;
  status: 'streaming' | 'ready';
  createdAt: number;
}

interface PageReview {
  status: 'running';
  received: number;
}

interface AiState {
  proposals: Proposal[];
  /** Proposition dépliée sur la page. */
  activeId: string | null;
  reviews: Record<string, PageReview>;
  setActive(id: string | null): void;
}

export const useAiStore = create<AiState>()((set) => ({
  proposals: [],
  activeId: null,
  reviews: {},
  setActive(activeId) {
    set({ activeId });
  },
}));

const controllers = new Map<string, AbortController>();

function patch(id: string, p: Partial<Proposal>): void {
  useAiStore.setState((s) => ({ proposals: s.proposals.map((x) => (x.id === id ? { ...x, ...p } : x)) }));
}

function remove(ids: string[]): void {
  const set = new Set(ids);
  for (const id of ids) {
    controllers.get(id)?.abort();
    controllers.delete(id);
  }
  useAiStore.setState((s) => ({
    proposals: s.proposals.filter((x) => !set.has(x.id)),
    activeId: s.activeId && set.has(s.activeId) ? null : s.activeId,
  }));
}

function requireKey(): string | null {
  const { apiKey } = useSettings.getState();
  if (apiKey) return apiKey;
  useUiStore.getState().openDialog('settings');
  toast.info('Clé API requise', 'Ajoutez votre clé Anthropic dans les paramètres pour réviser avec Claude.');
  return null;
}

function docContext(): string | undefined {
  const doc = getDoc();
  return doc ? `« ${doc.title} »` : undefined;
}

export function proposalFor(elementId: string): Proposal | undefined {
  return useAiStore.getState().proposals.find((p) => p.target.kind === 'element' && p.target.elementId === elementId);
}

function findElement(id: string): { page: PageModel; el: TextElement } | null {
  for (const page of getDoc()?.pages ?? []) {
    const el = page.elements.find((e) => e.id === id);
    if (el?.type === 'text') return { page, el };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Demandes                                                            */
/* ------------------------------------------------------------------ */

/** Révision d'un bloc éditable ; la proposition s'affiche sur la page. */
export async function reviseElement(pageId: string, el: TextElement, instruction: string): Promise<void> {
  if (!instruction.trim()) return;
  const apiKey = requireKey();
  if (!apiKey) return;
  const previous = proposalFor(el.id);
  if (previous) remove([previous.id]);
  const { aiModel, aiModels } = useSettings.getState();
  const proposal: Proposal = {
    id: uid('ai_'),
    pageId,
    target: { kind: 'element', elementId: el.id },
    before: el.text,
    after: '',
    instruction: instruction.trim(),
    model: aiModel,
    status: 'streaming',
    createdAt: Date.now(),
  };
  const ctrl = new AbortController();
  controllers.set(proposal.id, ctrl);
  useAiStore.setState((s) => ({ proposals: [...s.proposals, proposal], activeId: proposal.id }));
  try {
    const { reviseText } = await import('@/ai/claude');
    const after = await reviseText({
      apiKey,
      model: aiModel,
      catalog: aiModels,
      text: el.text,
      instruction,
      context: docContext(),
      signal: ctrl.signal,
      onDelta: (partial) => patch(proposal.id, { after: partial }),
    });
    if (!controllers.has(proposal.id)) return;
    if (after.trim() === el.text.trim()) {
      remove([proposal.id]);
      toast.info('Aucune modification', 'Claude n’a rien à changer à ce bloc pour cette consigne.');
      return;
    }
    patch(proposal.id, { after, status: 'ready' });
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AiError' && (err as { kind?: string }).kind === 'aborted';
    remove([proposal.id]);
    if (!aborted) toast.error('Révision IA impossible', err instanceof Error ? err.message : String(err));
  } finally {
    controllers.delete(proposal.id);
  }
}

/** Le bloc d'origine a-t-il déjà été remplacé par un élément éditable ? */
function elementForBlock(page: PageModel, block: TextBlock): TextElement | undefined {
  const frags = new Set(block.fragmentIndices);
  return page.elements.find(
    (e): e is TextElement => e.type === 'text' && !!e.origin && e.origin.itemIndices.some((i) => frags.has(i)),
  );
}

/**
 * Révision d'une page entière : blocs éditables et blocs d'origine sont
 * envoyés ensemble, chaque bloc modifié devient une proposition.
 */
export async function reviewPage(page: PageModel, instruction = PAGE_REVIEW_PROMPT): Promise<void> {
  const apiKey = requireKey();
  if (!apiKey) return;
  if (useAiStore.getState().reviews[page.id]) return;
  const targets = new Map<string, { target: ProposalTarget; text: string }>();
  let n = 0;
  for (const el of page.elements) {
    if (el.type === 'text' && el.text.trim()) targets.set(String(++n), { target: { kind: 'element', elementId: el.id }, text: el.text });
  }
  if (page.source) {
    const text = await extractPageText(page.source.sourceId, page.source.index).catch(() => null);
    for (const block of text?.blocks ?? []) {
      if (!block.text.trim() || elementForBlock(page, block)) continue;
      targets.set(String(++n), { target: { kind: 'block', block }, text: block.text });
    }
  }
  if (!targets.size) {
    toast.info('Rien à réviser', 'Cette page ne contient pas de texte.');
    return;
  }
  const { aiModel, aiModels } = useSettings.getState();
  const reviewKey = `page:${page.id}`;
  const ctrl = new AbortController();
  controllers.set(reviewKey, ctrl);
  useAiStore.setState((s) => ({ reviews: { ...s.reviews, [page.id]: { status: 'running', received: 0 } } }));
  try {
    const { reviewPage: run } = await import('@/ai/claude');
    const revisions = await run({
      apiKey,
      model: aiModel,
      catalog: aiModels,
      instruction,
      context: docContext(),
      blocks: [...targets.entries()].map(([id, t]) => ({ id, text: t.text })),
      signal: ctrl.signal,
      onProgress: (received) => useAiStore.setState((s) => ({ reviews: { ...s.reviews, [page.id]: { status: 'running', received } } })),
    });
    const fresh: Proposal[] = [];
    for (const r of revisions) {
      const t = targets.get(r.id)!;
      if (!r.text || r.text.trim() === t.text.trim()) continue;
      fresh.push({
        id: uid('ai_'),
        pageId: page.id,
        target: t.target,
        before: t.text,
        after: r.text,
        instruction,
        reason: r.reason || undefined,
        model: aiModel,
        status: 'ready',
        createdAt: Date.now(),
      });
    }
    // Une nouvelle revue remplace les propositions encore en attente sur ces blocs.
    const replaced = new Set(fresh.map((p) => (p.target.kind === 'element' ? `e:${p.target.elementId}` : `b:${p.target.block.id}`)));
    const stale = useAiStore
      .getState()
      .proposals.filter((p) => p.pageId === page.id && replaced.has(p.target.kind === 'element' ? `e:${p.target.elementId}` : `b:${p.target.block.id}`))
      .map((p) => p.id);
    remove(stale);
    useAiStore.setState((s) => ({ proposals: [...s.proposals, ...fresh], activeId: fresh[0]?.id ?? s.activeId }));
    if (fresh.length) toast.success(`${fresh.length} proposition${fresh.length > 1 ? 's' : ''} de Claude`, 'Validez-les une à une sur la page, ou toutes à la fois.');
    else toast.info('Page conforme', 'Claude ne propose aucune modification pour cette page.');
  } catch (err) {
    const aborted = err instanceof Error && (err as { kind?: string }).kind === 'aborted';
    if (!aborted) toast.error('Révision de la page impossible', err instanceof Error ? err.message : String(err));
  } finally {
    controllers.delete(reviewKey);
    useAiStore.setState((s) => {
      const reviews = { ...s.reviews };
      delete reviews[page.id];
      return { reviews };
    });
  }
}

export function cancelPageReview(pageId: string): void {
  controllers.get(`page:${pageId}`)?.abort();
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

function label(p: Proposal): string {
  const short = (p.reason || p.instruction).replace(/\s+/g, ' ');
  return `Révision IA : ${short.length > 40 ? `${short.slice(0, 39)}…` : short}`;
}

/** Applique une proposition (une entrée d'historique, annulable). */
export async function acceptProposal(id: string): Promise<boolean> {
  const p = useAiStore.getState().proposals.find((x) => x.id === id);
  if (!p || p.status !== 'ready') return false;
  const meta = { author: 'Claude', model: p.model, instruction: p.reason ? `${p.instruction} — ${p.reason}` : p.instruction };
  try {
    if (p.target.kind === 'element') {
      const found = findElement(p.target.elementId);
      if (!found) throw new Error('Le bloc visé n’existe plus.');
      updateElement<TextElement>(
        found.el.id,
        (d) => {
          d.text = p.after;
          d.rect.h = autoHeight(p.after, d.style, d.rect.w);
          noteRevision(d, 'ai', meta);
        },
        label(p),
      );
    } else {
      const page = getDoc()?.pages.find((pg) => pg.id === p.pageId);
      if (!page) throw new Error('La page visée n’existe plus.');
      const existing = elementForBlock(page, p.target.block);
      if (existing) {
        updateElement<TextElement>(
          existing.id,
          (d) => {
            d.text = p.after;
            d.rect.h = autoHeight(p.after, d.style, d.rect.w);
            noteRevision(d, 'ai', meta);
          },
          label(p),
        );
      } else {
        const el = await textElementFromBlock(page, p.target.block, authorName());
        el.text = p.after;
        el.rect.h = autoHeight(p.after, el.style, el.rect.w);
        noteRevision(el, 'ai', meta);
        addElement(page.id, el, label(p));
      }
    }
    remove([id]);
    return true;
  } catch (err) {
    toast.error('Proposition non appliquée', err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function rejectProposal(id: string): void {
  remove([id]);
}

/** Valide (dans l'ordre de lecture) toutes les propositions prêtes d'une page, ou du document. */
export async function acceptAll(pageId?: string): Promise<number> {
  const ids = useAiStore
    .getState()
    .proposals.filter((p) => p.status === 'ready' && (!pageId || p.pageId === pageId))
    .map((p) => p.id);
  let ok = 0;
  for (const id of ids) if (await acceptProposal(id)) ok++;
  if (ok) toast.success(`${ok} révision${ok > 1 ? 's' : ''} appliquée${ok > 1 ? 's' : ''}`, 'Chacune est annulable avec Ctrl/⌘ + Z.');
  return ok;
}

export function rejectAll(pageId?: string): void {
  remove(
    useAiStore
      .getState()
      .proposals.filter((p) => !pageId || p.pageId === pageId)
      .map((p) => p.id),
  );
}

/** Purge les propositions dont la cible a disparu (page ou bloc supprimé, document fermé). */
export function pruneProposals(): void {
  const doc = getDoc();
  const pages = new Map((doc?.pages ?? []).map((p) => [p.id, p]));
  const dead = useAiStore
    .getState()
    .proposals.filter((p) => {
      const page = pages.get(p.pageId);
      if (!page) return true;
      return p.target.kind === 'element' && !page.elements.some((e) => e.id === (p.target as { elementId: string }).elementId);
    })
    .map((p) => p.id);
  if (dead.length) remove(dead);
}
