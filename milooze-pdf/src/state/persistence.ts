/**
 * Persistance : autosauvegarde de la session dans IndexedDB (zéro perte en cas
 * de fermeture ou de plantage) et fichiers projet portables (.milooze.json).
 */
import { createStore, del, get, set } from 'idb-keyval';
import { base64ToBytes, bytesToBase64 } from '@/lib/download';
import type { DocumentModel, SourceDoc } from './types';

const store = typeof indexedDB !== 'undefined' ? createStore('milooze-pdf', 'session') : undefined;

export interface SessionMeta {
  version: 1;
  savedAt: number;
  doc: DocumentModel;
  sources: SourceDoc[];
  primarySourceId: string | null;
}

const META_KEY = 'session:meta';
const bytesKey = (id: string) => `session:bytes:${id}`;

export async function saveSessionBytes(sourceId: string, bytes: Uint8Array): Promise<void> {
  if (!store) return;
  await set(bytesKey(sourceId), bytes, store);
}

export async function saveSessionMeta(meta: Omit<SessionMeta, 'version' | 'savedAt'>): Promise<void> {
  if (!store) return;
  const payload: SessionMeta = { version: 1, savedAt: Date.now(), ...meta };
  await set(META_KEY, payload, store);
}

export async function readSessionMeta(): Promise<SessionMeta | null> {
  if (!store) return null;
  try {
    const meta = (await get(META_KEY, store)) as SessionMeta | undefined;
    if (!meta || meta.version !== 1 || !meta.doc?.pages?.length) return null;
    return meta;
  } catch {
    return null;
  }
}

export async function readSessionBytes(sourceId: string): Promise<Uint8Array | null> {
  if (!store) return null;
  const v = await get(bytesKey(sourceId), store);
  return v instanceof Uint8Array ? v : null;
}

export async function clearSession(): Promise<void> {
  if (!store) return;
  const meta = await readSessionMeta();
  await del(META_KEY, store);
  if (meta) await Promise.all(meta.sources.map((s) => del(bytesKey(s.id), store)));
}

/* ------------------------------------------------------------------ */
/* Fichier projet                                                      */
/* ------------------------------------------------------------------ */

export const PROJECT_FORMAT = 'milooze-pdf';
/** Format des projets créés avant le renommage, toujours lisible. */
const LEGACY_FORMATS = ['pdf-architect-refiner'];

export interface ProjectFile {
  format: typeof PROJECT_FORMAT;
  version: 1;
  savedAt: string;
  doc: DocumentModel;
  primarySourceId: string | null;
  sources: (SourceDoc & { data: string })[];
}

export function serializeProject(
  doc: DocumentModel,
  sources: SourceDoc[],
  primarySourceId: string | null,
  bytesOf: (id: string) => Uint8Array,
): string {
  const file: ProjectFile = {
    format: PROJECT_FORMAT,
    version: 1,
    savedAt: new Date().toISOString(),
    doc,
    primarySourceId,
    sources: sources.map((s) => ({ ...s, data: bytesToBase64(bytesOf(s.id)) })),
  };
  return JSON.stringify(file);
}

export function parseProject(text: string): { doc: DocumentModel; primarySourceId: string | null; sources: { source: SourceDoc; bytes: Uint8Array }[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('Fichier projet illisible (JSON invalide)');
  }
  const file = raw as Partial<ProjectFile>;
  const known = file.format === PROJECT_FORMAT || LEGACY_FORMATS.includes(String(file.format));
  if (!known || file.version !== 1 || !file.doc || !Array.isArray(file.sources)) {
    throw new Error('Ce fichier n’est pas un projet Milooze PDF');
  }
  return {
    doc: file.doc,
    primarySourceId: file.primarySourceId ?? null,
    sources: file.sources.map(({ data, ...source }) => ({ source: source as SourceDoc, bytes: base64ToBytes(data) })),
  };
}
