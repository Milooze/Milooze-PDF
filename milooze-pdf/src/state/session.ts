/**
 * Orchestration des ouvertures / fermetures de documents (UI + moteur + stores).
 */
import { importedBookmarks, importInsertedBookmarks } from './bookmarkActions';
import { PdfError, errorMessage } from '@/engine/errors';
import { completeInspection, importPdfBytes } from '@/engine/importer';
import { getPdfBytes, releaseAllPdfs, releasePdf } from '@/engine/pdfjs';
import { clearThumbnails } from '@/engine/render';
import { clearTextCache } from '@/engine/text';
import { downloadBlob } from '@/lib/download';
import { plural, sanitizeFileName } from '@/lib/format';
import { insertSourcePages } from './commands';
import { getDoc, useDocStore } from './documentStore';
import { documentFromSource } from './factories';
import {
  clearSession,
  parseProject,
  readSessionBytes,
  readSessionMeta,
  saveSessionBytes,
  serializeProject,
  type SessionMeta,
} from './persistence';
import { toast } from './toastStore';
import type { DocumentModel, SourceDoc } from './types';
import { requestPassword, useUiStore } from './uiStore';

async function readFile(file: File): Promise<Uint8Array> {
  try {
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    throw new PdfError('unreadable');
  }
}

function setLoading(fileName: string, phase: string, progress: number) {
  useUiStore.getState().setLoading({ fileName, phase, progress });
}

function inspectInBackground(source: SourceDoc, bytes: Uint8Array) {
  void completeInspection(source, bytes).then((patch) => {
    useDocStore.getState().updateSource(source.id, patch);
    if (patch.editable === false && !source.encrypted) {
      toast.warning(
        'Structure PDF non standard',
        'L’export recomposera ce document en images haute résolution pour garantir sa fidélité.',
      );
    }
  });
}

async function resetWorkspace() {
  await releaseAllPdfs();
  clearThumbnails();
  clearTextCache();
  useDocStore.getState().close();
  useUiStore.getState().reset();
}

export function reportError(err: unknown, fallbackTitle = 'Ouverture impossible') {
  if (err instanceof PdfError) {
    if (err.code === 'password-cancelled') {
      toast.info(err.title, err.hint);
      return;
    }
    toast.error(err.title, err.hint);
    return;
  }
  toast.error(fallbackTitle, errorMessage(err));
}

/** Ouvre des octets PDF comme nouveau document principal. */
export async function openPdfBytes(bytes: Uint8Array, name: string): Promise<boolean> {
  setLoading(name, 'Analyse de la structure…', 0.05);
  try {
    const source = await importPdfBytes(bytes, name, {
      primary: true,
      prompt: requestPassword,
      onProgress: (p) =>
        setLoading(name, p.phase === 'parsing' ? 'Analyse de la structure…' : `Lecture des pages ${p.done}/${p.total}…`, 0.1 + 0.85 * (p.done / Math.max(1, p.total))),
    });
    // L'ancien document n'est libéré qu'une fois le nouveau valide.
    const previous = Object.keys(useDocStore.getState().sources);
    await Promise.all(previous.filter((id) => id !== source.id).map((id) => releasePdf(id)));
    clearThumbnails();
    clearTextCache();
    useUiStore.getState().reset();
    const doc = documentFromSource(source);
    // Plan du PDF repris en signets (modifiables, réécrits à l'export).
    const bookmarks = await importedBookmarks(source.id, doc.pages);
    if (bookmarks.length) doc.bookmarks = bookmarks;
    useDocStore.getState().load([source], doc);
    useUiStore.getState().setActivePage(doc.pages[0]?.id ?? null);
    inspectInBackground(source, bytes);
    void saveSessionBytes(source.id, bytes).catch(() => undefined);
    toast.success(`« ${name} » ouvert`, `${plural(source.pageCount, 'page', 'pages')}${source.info.generator ? ` · ${source.info.generator}` : ''}`);
    return true;
  } catch (err) {
    reportError(err);
    return false;
  } finally {
    useUiStore.getState().setLoading(null);
  }
}

export async function openPdfFile(file: File): Promise<boolean> {
  try {
    const bytes = await readFile(file);
    return await openPdfBytes(bytes, file.name);
  } catch (err) {
    reportError(err);
    return false;
  }
}

export async function openSample(): Promise<boolean> {
  setLoading('exemple.pdf', 'Génération du document d’exemple…', 0.2);
  try {
    const { createSamplePdf } = await import('@/engine/sample');
    const bytes = await createSamplePdf();
    return await openPdfBytes(bytes, 'Rapport_IA_exemple.pdf');
  } catch (err) {
    useUiStore.getState().setLoading(null);
    reportError(err, 'Génération impossible');
    return false;
  }
}

async function loadFromParts(
  doc: DocumentModel,
  parts: { source: SourceDoc; bytes: Uint8Array }[],
  label: string,
): Promise<void> {
  await resetWorkspace();
  const sources: SourceDoc[] = [];
  for (const [i, { source, bytes }] of parts.entries()) {
    setLoading(label, `Ouverture de « ${source.name} »…`, (i + 0.5) / parts.length);
    const reopened = await importPdfBytes(bytes, source.name, {
      primary: source.primary,
      sourceId: source.id,
      prompt: requestPassword,
      importedAt: source.importedAt,
    });
    sources.push({ ...reopened, info: { ...reopened.info, ...source.info } });
  }
  useDocStore.getState().load(sources, doc);
  useUiStore.getState().setActivePage(doc.pages[0]?.id ?? null);
  for (const s of sources) {
    inspectInBackground(s, parts.find((p) => p.source.id === s.id)!.bytes);
  }
  await Promise.all(parts.map((p) => saveSessionBytes(p.source.id, p.bytes).catch(() => undefined)));
}

export async function openProjectFile(file: File): Promise<boolean> {
  setLoading(file.name, 'Lecture du projet…', 0.05);
  try {
    const project = parseProject(await file.text());
    await loadFromParts(project.doc, project.sources, file.name);
    toast.success('Projet restauré', `« ${project.doc.title} » · ${plural(project.doc.pages.length, 'page', 'pages')}`);
    return true;
  } catch (err) {
    reportError(err, 'Projet illisible');
    return false;
  } finally {
    useUiStore.getState().setLoading(null);
  }
}

export function isProjectFile(file: File): boolean {
  return /\.(milooze|refiner)(\.json)?$/i.test(file.name) || (file.type === 'application/json' && /milooze|refiner/i.test(file.name));
}

export async function openAnyFile(file: File): Promise<boolean> {
  if (isProjectFile(file) || /\.json$/i.test(file.name)) return openProjectFile(file);
  return openPdfFile(file);
}

export async function readRecoverableSession(): Promise<SessionMeta | null> {
  return readSessionMeta();
}

export async function restoreSession(meta: SessionMeta): Promise<boolean> {
  setLoading(meta.doc.title, 'Restauration de la session…', 0.05);
  try {
    const parts: { source: SourceDoc; bytes: Uint8Array }[] = [];
    for (const source of meta.sources) {
      const bytes = await readSessionBytes(source.id);
      if (!bytes) throw new Error(`Données du fichier « ${source.name} » introuvables`);
      parts.push({ source, bytes });
    }
    await loadFromParts(meta.doc, parts, meta.doc.title);
    toast.success('Session restaurée', 'Vos modifications non exportées ont été récupérées.');
    return true;
  } catch (err) {
    reportError(err, 'Restauration impossible');
    return false;
  } finally {
    useUiStore.getState().setLoading(null);
  }
}

export async function discardSession(): Promise<void> {
  await clearSession().catch(() => undefined);
}

/** Insère toutes les pages d'un autre PDF à la position donnée. */
export async function insertPdfFile(file: File, atIndex: number): Promise<void> {
  setLoading(file.name, 'Lecture du PDF à insérer…', 0.1);
  try {
    const bytes = await readFile(file);
    const source = await importPdfBytes(bytes, file.name, { primary: false, prompt: requestPassword });
    useDocStore.getState().addSource(source);
    insertSourcePages(source, atIndex);
    void importInsertedBookmarks(source.id, file.name);
    inspectInBackground(source, bytes);
    void saveSessionBytes(source.id, bytes).catch(() => undefined);
    toast.success(`${plural(source.pageCount, 'page insérée', 'pages insérées')}`, `Depuis « ${file.name} »`);
  } catch (err) {
    reportError(err, 'Insertion impossible');
  } finally {
    useUiStore.getState().setLoading(null);
  }
}

export async function closeDocument(): Promise<void> {
  await resetWorkspace();
  await discardSession();
}

export function saveProjectFile(): void {
  const doc = getDoc();
  const { sources, primarySourceId } = useDocStore.getState();
  if (!doc) return;
  try {
    const used = new Set(doc.pages.map((p) => p.source?.sourceId).filter(Boolean) as string[]);
    if (primarySourceId) used.add(primarySourceId);
    const list = Object.values(sources).filter((s) => used.has(s.id));
    const json = serializeProject(doc, list, primarySourceId, getPdfBytes);
    downloadBlob(json, `${sanitizeFileName(doc.title)}.milooze.json`, 'application/json');
    toast.success('Projet enregistré', 'Rouvrez ce fichier pour reprendre la relecture là où vous l’avez laissée.');
  } catch (err) {
    toast.error('Enregistrement impossible', errorMessage(err));
  }
}
