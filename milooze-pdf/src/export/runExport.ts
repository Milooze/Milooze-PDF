/**
 * Point d'entrée de l'export : PDF (standard, OCR, PDF/A) ou données
 * structurées, téléchargement et retour utilisateur.
 */
import { downloadBlob } from '@/lib/download';
import { formatBytes, sanitizeFileName, stripExtension } from '@/lib/format';
import { formatPageRanges } from '@/lib/pageRange';
import { zipFiles } from '@/lib/zip';
import type { DocumentModel } from '@/state/types';
import { getDoc, getPrimarySource, useDocStore } from '@/state/documentStore';
import type { ExportSettings } from '@/state/types';
import type { ComposeProgress } from './compose';
import { FORMAT_INFO } from './presets';
import type { ProtectOptions } from './encrypt';

export interface ExportOutcome {
  fileName: string;
  size: number;
  warnings: string[];
  details: string[];
  /** Fichier produit (partage système, nouvel enregistrement). */
  file: File;
}

export interface ExportDelivery {
  /** Télécharge le fichier dès la fin de l'export (par défaut). */
  download?: boolean;
  /** Mot de passe et droits du PDF (jamais enregistrés dans les réglages). */
  protect?: ProtectOptions;
  /**
   * Pages à exporter (indices à partir de 0), par fichier : un groupe = un
   * fichier ; plusieurs groupes = une archive zip. Absent : tout le document.
   */
  pageGroups?: number[][];
}

export function defaultBaseName(): string {
  const doc = getDoc();
  const primary = getPrimarySource();
  return sanitizeFileName(doc?.title || stripExtension(primary?.name ?? 'document'));
}

export async function runExport(
  settings: ExportSettings,
  baseName: string,
  onProgress?: (p: ComposeProgress) => void,
  signal?: AbortSignal,
  delivery: ExportDelivery = {},
): Promise<ExportOutcome> {
  const download = delivery.download ?? true;
  const full = getDoc();
  if (!full) throw new Error('Aucun document ouvert');
  const { sources } = useDocStore.getState();
  const primary = getPrimarySource();
  const info = FORMAT_INFO[settings.format];
  const base = `${sanitizeFileName(baseName || 'document')}${settings.fileSuffix ?? ''}`;
  const revision = useDocStore.getState().revision;
  const groups = delivery.pageGroups?.map((g) => g.filter((i) => i >= 0 && i < full.pages.length)).filter((g) => g.length);
  const subset = (indices: number[]): DocumentModel => ({ ...full, pages: indices.map((i) => full.pages[i]) });
  // Extraction : le document n'est pas « exporté » pour autant.
  const partial = !!groups?.length && !(groups.length === 1 && groups[0].length === full.pages.length && groups[0].every((p, i) => p === i));
  const markExported = () => {
    if (!partial) useDocStore.setState({ exportedRevision: revision });
  };

  // Découpage en plusieurs PDF : une composition par fichier, réunis dans une archive.
  if (groups && groups.length > 1 && (settings.format === 'pdf' || settings.format === 'pdf-ocr')) {
    const { composePdf } = await import('./compose');
    const entries: { name: string; data: Uint8Array }[] = [];
    const warnings = new Set<string>();
    const used = new Set<string>();
    for (const [k, g] of groups.entries()) {
      const scale = (p: ComposeProgress) => onProgress?.({ phase: `Fichier ${k + 1} / ${groups.length} · ${p.phase}`, ratio: (k + p.ratio) / groups.length });
      const result = await composePdf(subset(g), sources, { settings, fileName: base, onProgress: scale, signal, protect: delivery.protect });
      result.warnings.forEach((w) => warnings.add(w));
      let name = `${base}-p${formatPageRanges(g).replace(/, /g, '_')}.pdf`;
      for (let n = 2; used.has(name); n++) name = `${base}-p${formatPageRanges(g).replace(/, /g, '_')}-${n}.pdf`;
      used.add(name);
      entries.push({ name, data: result.bytes });
    }
    onProgress?.({ phase: 'Création de l’archive', ratio: 1 });
    const zipName = `${base}.zip`;
    const zip = zipFiles(entries);
    const file = new File([zip as Uint8Array<ArrayBuffer>], zipName, { type: 'application/zip' });
    if (download) downloadBlob(file, zipName, file.type);
    markExported();
    return { fileName: zipName, size: zip.byteLength, warnings: [...warnings], details: [`${entries.length} fichiers PDF dans l’archive`], file };
  }

  const doc = groups?.length ? subset(groups.flat()) : full;
  const fileName = groups?.length && partial ? `${base}-p${formatPageRanges(groups.flat()).replace(/, /g, '_')}.${info.ext}` : `${base}.${info.ext}`;

  if (settings.format === 'markdown' || settings.format === 'json') {
    onProgress?.({ phase: 'Extraction de la structure', ratio: 0.3 });
    const { extractStructure, toMarkdown } = await import('./structured');
    const structure = await extractStructure(doc, primary);
    const content = settings.format === 'json' ? JSON.stringify(structure, null, 2) : toMarkdown(structure);
    onProgress?.({ phase: 'Terminé', ratio: 1 });
    const file = new File([content], fileName, { type: `${info.mime};charset=utf-8` });
    if (download) downloadBlob(file, fileName, file.type);
    markExported();
    const blocks = structure.pages.reduce((n, p) => n + p.blocks.length, 0);
    return { fileName, size: file.size, warnings: [], details: [`${blocks} blocs de texte extraits`], file };
  }

  onProgress?.({ phase: 'Chargement du moteur d’export', ratio: 0.01 });
  const { composePdf } = await import('./compose');
  const result = await composePdf(doc, sources, { settings, fileName, onProgress, signal, protect: delivery.protect });
  const file = new File([result.bytes as Uint8Array<ArrayBuffer>], fileName, { type: 'application/pdf' });
  if (download) downloadBlob(file, fileName, file.type);
  markExported();
  const details: string[] = [];
  if (partial) details.push(`${doc.pages.length} page${doc.pages.length > 1 ? 's' : ''} sur ${full.pages.length}`);
  if (result.compression?.recompressed) {
    details.push(`${result.compression.recompressed} image(s) recompressée(s), −${formatBytes(result.compression.savedBytes)}`);
  }
  if (result.ocrPages) details.push(`Couche OCR ajoutée sur ${result.ocrPages} page(s)`);
  if (result.redactedPages) details.push(`${result.redactedPages} page(s) caviardée(s)`);
  if (settings.quality === 'archive') details.push('Métadonnées PDF/A-2b et profil sRGB incorporés');
  else if (delivery.protect) details.push(delivery.protect.userPassword ? 'Protégé par mot de passe (AES-256)' : 'Droits restreints (AES-256)');
  const warnings = [...result.warnings];
  if (settings.quality === 'archive') {
    const missing = Object.values(sources).flatMap((s) => s.info.nonEmbeddedFonts);
    if (missing.length) warnings.push(`Polices non incorporées dans la source (${[...new Set(missing)].slice(0, 3).join(', ')}) : la conformité PDF/A stricte n’est pas garantie.`);
  }
  return { fileName, size: result.bytes.byteLength, warnings, details, file };
}
