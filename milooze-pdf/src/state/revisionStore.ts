/**
 * Comparaison avec une autre révision : le PDF de référence est ouvert à
 * part (il n'entre ni dans le document, ni dans la session, ni dans l'export).
 */
import { create } from 'zustand';
import { importPdfBytes } from '@/engine/importer';
import { releasePdf } from '@/engine/pdfjs';
import { pickFiles } from '@/lib/download';
import { uid } from '@/lib/id';
import { reportError } from './session';
import type { SourceDoc } from './types';
import { requestPassword, useUiStore } from './uiStore';

interface RevisionState {
  /** Autre révision ouverte pour la comparaison. */
  reference: SourceDoc | null;
  /** false : la référence est l'ancienne révision et le document ouvert la nouvelle. */
  swapped: boolean;
  opening: boolean;
}

export const useRevision = create<RevisionState>(() => ({ reference: null, swapped: false, opening: false }));

/** Choisit un PDF (ou prend celui donné) et ouvre la comparaison de révisions. */
export async function compareWithRevision(file?: File): Promise<void> {
  const picked = file ?? (await pickFiles('application/pdf,.pdf'))[0];
  if (!picked) return;
  useRevision.setState({ opening: true });
  try {
    const bytes = new Uint8Array(await picked.arrayBuffer());
    const source = await importPdfBytes(bytes, picked.name, { primary: false, prompt: requestPassword, sourceId: uid('rev_') });
    const previous = useRevision.getState().reference;
    if (previous) void releasePdf(previous.id);
    useRevision.setState({ reference: source, swapped: false });
    useUiStore.getState().setDiffOpen(false);
  } catch (err) {
    reportError(err, 'Comparaison impossible');
  } finally {
    useRevision.setState({ opening: false });
  }
}

// Ouvrir la comparaison original ↔ version raffinée, ou aller à une page du
// document (recherche, révision IA…), ferme la comparaison de révisions.
useUiStore.subscribe((s, prev) => {
  if (!useRevision.getState().reference) return;
  if ((s.diffOpen && !prev.diffOpen) || (s.scrollRequest && s.scrollRequest !== prev.scrollRequest) || (s.tablePick && !prev.tablePick)) closeRevision();
});

export function swapRevisions(): void {
  useRevision.setState((s) => ({ swapped: !s.swapped }));
}

export function closeRevision(): void {
  const ref = useRevision.getState().reference;
  if (!ref) return;
  useRevision.setState({ reference: null, swapped: false });
  // Laisse la vue se démonter avant de libérer le document.
  setTimeout(() => void releasePdf(ref.id), 500);
}
