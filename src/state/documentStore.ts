/**
 * Store du document : sources PDF (immuables) + historique du modèle.
 * Toute modification passe par `apply(label, recette)` : la recette Immer
 * produit un nouvel état immuable, enregistré dans l'historique.
 */
import { create } from 'zustand';
import { produce, type Draft } from 'immer';
import { commit, createHistory, jumpTo, redo, sealHistory, undo, type History } from './history';
import type { DocumentModel, SourceDoc } from './types';

export interface ApplyOptions {
  /** Clé de fusion : les commandes consécutives de même clé forment une seule entrée. */
  coalesce?: string;
}

interface DocumentState {
  sources: Record<string, SourceDoc>;
  primarySourceId: string | null;
  history: History<DocumentModel> | null;
  /** Incrémenté à chaque modification (autosauvegarde, diff). */
  revision: number;
  /** Révision au dernier export réussi. */
  exportedRevision: number;

  load(sources: SourceDoc[], doc: DocumentModel): void;
  close(): void;
  addSource(source: SourceDoc): void;
  updateSource(id: string, patch: Partial<SourceDoc>): void;
  apply(label: string, recipe: (draft: Draft<DocumentModel>) => void, opts?: ApplyOptions): boolean;
  undo(): string | null;
  redo(): string | null;
  jumpTo(index: number): void;
  seal(): void;
  markExported(): void;
}

export const useDocStore = create<DocumentState>()((set, get) => ({
  sources: {},
  primarySourceId: null,
  history: null,
  revision: 0,
  exportedRevision: 0,

  load(sources, doc) {
    const primary = sources.find((s) => s.primary) ?? sources[0] ?? null;
    set({
      sources: Object.fromEntries(sources.map((s) => [s.id, s])),
      primarySourceId: primary?.id ?? null,
      history: createHistory(doc),
      revision: 1,
      exportedRevision: 1,
    });
  },

  close() {
    set({ sources: {}, primarySourceId: null, history: null, revision: 0, exportedRevision: 0 });
  },

  addSource(source) {
    set((s) => ({ sources: { ...s.sources, [source.id]: source } }));
  },

  updateSource(id, patch) {
    set((s) => {
      const current = s.sources[id];
      if (!current) return s;
      return { sources: { ...s.sources, [id]: { ...current, ...patch } } };
    });
  },

  apply(label, recipe, opts) {
    const h = get().history;
    if (!h) return false;
    const next = produce(h.present, recipe);
    if (next === h.present) return false;
    set((s) => ({ history: commit(h, next, label, opts?.coalesce), revision: s.revision + 1 }));
    return true;
  },

  undo() {
    const h = get().history;
    if (!h) return null;
    const label = h.past[h.past.length - 1]?.label ?? null;
    const next = undo(h);
    if (!next) return null;
    set((s) => ({ history: next, revision: s.revision + 1 }));
    return label;
  },

  redo() {
    const h = get().history;
    if (!h) return null;
    const label = h.future[0]?.label ?? null;
    const next = redo(h);
    if (!next) return null;
    set((s) => ({ history: next, revision: s.revision + 1 }));
    return label;
  },

  jumpTo(index) {
    const h = get().history;
    if (!h) return;
    const next = jumpTo(h, index);
    if (next !== h) set((s) => ({ history: next, revision: s.revision + 1 }));
  },

  seal() {
    const h = get().history;
    if (h) set({ history: sealHistory(h) });
  },

  markExported() {
    set((s) => ({ exportedRevision: s.revision }));
  },
}));

export const selectDoc = (s: DocumentState) => s.history?.present ?? null;

export function useDoc(): DocumentModel | null {
  return useDocStore(selectDoc);
}

export function getDoc(): DocumentModel | null {
  return useDocStore.getState().history?.present ?? null;
}

export function getPrimarySource(): SourceDoc | null {
  const { sources, primarySourceId } = useDocStore.getState();
  return primarySourceId ? (sources[primarySourceId] ?? null) : null;
}
