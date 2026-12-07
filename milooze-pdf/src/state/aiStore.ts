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
import { setElementText, textElementFromBlock } from './textOps';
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

/** Relecture de tout le document, page après page. */
export interface DocumentReview {
  running: boolean;
  /** Pages relues / à relire (pages avec du texte). */
  done: number;
  total: number;
  /** Propositions créées et pages concernées. */
  proposals: number;
  pages: number;
  /** Pages dont la relecture a échoué. */
  failed: number;
  stopped: boolean;
  finishedAt?: number;
}

interface AiState {
  proposals: Proposal[];
  /** Proposition dépliée sur la page. */
  activeId: string | null;
  reviews: Record<string, PageReview>;
  docReview: DocumentReview | null;
  setActive(id: string | null): void;
}

export const useAiStore = create<AiState>()((set) => ({
  proposals: [],
  activeId: null,
  reviews: {},
  docReview: null,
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

/** Blocs de texte d'une page à envoyer en révision (éditables, puis d'origine non remplacés). */
async function pageTargets(page: PageModel): Promise<Map<string, { target: ProposalTarget; text: string }>> {
  const targets = new Map<string, { target: ProposalTarget; text: string }>();
  let n = 0;
  for (const el of page.elements) {
    if (el.type === 'text' && el.text.trim()) targets.set(String(++n), { target: { kind: 'element', elementId: el.id }, text: el.text });
  }
  if (page.source) {
    const text = await extractPageText(page.source.sourceId, page.source.index).catch(() => null);
    for (const block of text?.blocks ?? []) {
      if (!block.text.trim() || elementForBlock(page, block)) continue;
      targets.set(String(++n), { target: { kind: 'block', block }, text: block.rawText });
    }
  }
  return targets;
}

/**
 * Révision d'une page entière : blocs éditables et blocs d'origine sont
 * envoyés ensemble, chaque bloc modifié devient une proposition. Renvoie le
 * nombre de propositions (−1 en cas d'échec). `quiet` : pas de message par
 * page (relecture du document).
 */
export async function reviewPage(page: PageModel, instruction = PAGE_REVIEW_PROMPT, opts: { quiet?: boolean } = {}): Promise<number> {
  const apiKey = requireKey();
  if (!apiKey) return -1;
  if (useAiStore.getState().reviews[page.id]) return -1;
  const targets = await pageTargets(page);
  if (!targets.size) {
    if (!opts.quiet) toast.info('Rien à réviser', 'Cette page ne contient pas de texte.');
    return 0;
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
    useAiStore.setState((s) => ({ proposals: [...s.proposals, ...fresh], activeId: s.activeId ?? fresh[0]?.id ?? null }));
    if (!opts.quiet) {
      if (fresh.length) toast.success(`${fresh.length} proposition${fresh.length > 1 ? 's' : ''} de Claude`, 'Validez-les une à une sur la page, ou toutes à la fois.');
      else toast.info('Page conforme', 'Claude ne propose aucune modification pour cette page.');
    }
    return fresh.length;
  } catch (err) {
    const aborted = err instanceof Error && (err as { kind?: string }).kind === 'aborted';
    if (aborted) return -2;
    if (!opts.quiet) toast.error('Révision de la page impossible', err instanceof Error ? err.message : String(err));
    else throw err;
    return -1;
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

let docReviewStop = false;

/**
 * Relecture de tout le document : les pages qui contiennent du texte sont
 * relues l'une après l'autre (une requête par page), les propositions
 * s'ajoutent au fur et à mesure et se valident avec la barre de revue ou la
 * liste de l'inspecteur « Document ».
 */
export async function reviewDocument(instruction = PAGE_REVIEW_PROMPT): Promise<void> {
  if (!requireKey()) return;
  if (useAiStore.getState().docReview?.running) return;
  const doc = getDoc();
  if (!doc) return;
  docReviewStop = false;
  useAiStore.setState({ docReview: { running: true, done: 0, total: 0, proposals: 0, pages: 0, failed: 0, stopped: false } });
  // Pages à relire : celles qui ont du texte (lu en amont, pour annoncer le total).
  const pages: PageModel[] = [];
  for (const page of doc.pages) {
    const hasText = page.elements.some((e) => e.type === 'text' && e.text.trim()) || (page.source ? ((await extractPageText(page.source.sourceId, page.source.index).catch(() => null))?.charCount ?? 0) > 0 : false);
    if (hasText) pages.push(page);
  }
  if (!pages.length || docReviewStop) {
    useAiStore.setState({ docReview: null });
    if (!pages.length) toast.info('Rien à réviser', 'Le document ne contient pas de texte sélectionnable (scan : lancez d’abord la reconnaissance du texte).');
    return;
  }
  const state: DocumentReview = { running: true, done: 0, total: pages.length, proposals: 0, pages: 0, failed: 0, stopped: false };
  const publish = () => useAiStore.setState({ docReview: { ...state } });
  publish();
  let lastError = '';
  for (const page of pages) {
    if (docReviewStop) break;
    // La page a pu être supprimée pendant la relecture.
    const current = getDoc()?.pages.find((p) => p.id === page.id);
    if (current) {
      try {
        const n = await reviewPage(current, instruction, { quiet: true });
        if (n === -2) break;
        if (n > 0) {
          state.proposals += n;
          state.pages++;
        }
      } catch (err) {
        state.failed++;
        lastError = err instanceof Error ? err.message : String(err);
        // Clé refusée, quota épuisé : inutile d'insister sur les pages suivantes.
        if (/401|403|authentication|permission|crédit|credit|quota/i.test(lastError)) break;
      }
    }
    state.done++;
    publish();
  }
  state.running = false;
  state.stopped = docReviewStop || state.done < state.total;
  state.finishedAt = Date.now();
  publish();
  const summary = state.proposals
    ? `${state.proposals} proposition${state.proposals > 1 ? 's' : ''} sur ${state.pages} page${state.pages > 1 ? 's' : ''} : validez-les une à une ou toutes à la fois.`
    : 'Claude ne propose aucune modification.';
  if (state.failed) toast.warning(`Relecture ${state.stopped ? 'interrompue' : 'terminée'} avec ${state.failed} erreur${state.failed > 1 ? 's' : ''}`, `${summary} ${lastError}`);
  else if (state.stopped) toast.info('Relecture interrompue', `${state.done} page${state.done > 1 ? 's' : ''} relue${state.done > 1 ? 's' : ''} sur ${state.total}. ${summary}`);
  else toast.success('Relecture du document terminée', summary);
  const first = useAiStore.getState().proposals.find((p) => p.status === 'ready');
  if (first) {
    useAiStore.getState().setActive(first.id);
    useUiStore.getState().scrollToPage(first.pageId, first.target.kind === 'element' ? first.target.elementId : undefined);
  }
}

/** Arrête la relecture du document (la page en cours est abandonnée). */
export function stopDocumentReview(): void {
  docReviewStop = true;
  for (const id of Object.keys(useAiStore.getState().reviews)) cancelPageReview(id);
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
          setElementText(d, p.after);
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
            setElementText(d, p.after);
            noteRevision(d, 'ai', meta);
          },
          label(p),
        );
      } else {
        const el = await textElementFromBlock(page, p.target.block, authorName());
        setElementText(el, p.after);
        noteRevision(el, 'ai', meta);
        // Pas de sélection : la validation se poursuit depuis la barre de revue ou le rapport.
        addElement(page.id, el, label(p), { select: false });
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
