/** Actions de page avec retour utilisateur (toasts, annulation rapide). */
import { pickFiles } from '@/lib/download';
import { deletePages, duplicatePages, insertBlankPage, insertTemplate, type TemplateId } from './commands';
import { getDoc, useDocStore } from './documentStore';
import { insertPdfFile } from './session';
import { toast } from './toastStore';
import { useUiStore } from './uiStore';

export function undoAction() {
  return { label: 'Annuler', run: () => useDocStore.getState().undo() };
}

export function deletePagesWithUndo(ids: string[]): void {
  const doc = getDoc();
  if (!doc || !ids.length) return;
  if (ids.length >= doc.pages.length) {
    toast.warning('Suppression impossible', 'Un document doit conserver au moins une page.');
    return;
  }
  if (deletePages(ids)) {
    toast.success(ids.length > 1 ? `${ids.length} pages supprimées` : 'Page supprimée', undefined, undoAction());
  }
}

export function duplicatePagesWithFeedback(ids: string[]): void {
  duplicatePages(ids);
  toast.success(ids.length > 1 ? `${ids.length} pages dupliquées` : 'Page dupliquée', undefined, undoAction());
}

export function activePageIndex(): number {
  const doc = getDoc();
  if (!doc) return 0;
  const i = doc.pages.findIndex((p) => p.id === useUiStore.getState().activePageId);
  return i < 0 ? 0 : i;
}

export function insertBlankAfterActive(size?: { width: number; height: number }): void {
  insertBlankPage(activePageIndex() + 1, size);
}

export function insertTemplateAfterActive(id: TemplateId): void {
  insertTemplate(id, activePageIndex() + 1);
}

export async function insertPdfAfterActive(): Promise<void> {
  const [file] = await pickFiles('application/pdf,.pdf');
  if (file) await insertPdfFile(file, activePageIndex() + 1);
}

export function goToPage(delta: number): void {
  const doc = getDoc();
  if (!doc?.pages.length) return;
  const i = Math.max(0, Math.min(doc.pages.length - 1, activePageIndex() + delta));
  useUiStore.getState().scrollToPage(doc.pages[i].id);
}
