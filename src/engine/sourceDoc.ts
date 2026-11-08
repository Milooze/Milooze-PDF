/**
 * Documents source ouverts avec pdf-lib (lecture des flux de contenu :
 * effacement natif, styles du texte d'origine), mis en cache par source et
 * libérés quand la source est fermée.
 */
import { PDFDocument } from 'pdf-lib';
import { getPdfBytes, hasPdf, onRegistryChange } from './pdfjs';

const docs = new Map<string, Promise<PDFDocument>>();

export function loadSourceDoc(sourceId: string): Promise<PDFDocument> {
  let p = docs.get(sourceId);
  if (!p) {
    p = PDFDocument.load(getPdfBytes(sourceId), { updateMetadata: false });
    p.catch(() => docs.delete(sourceId));
    docs.set(sourceId, p);
  }
  return p;
}

onRegistryChange(() => {
  for (const id of [...docs.keys()]) if (!hasPdf(id)) docs.delete(id);
});
