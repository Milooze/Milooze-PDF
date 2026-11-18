/**
 * Point d'entrée de l'export : PDF (standard, OCR, PDF/A) ou données
 * structurées, téléchargement et retour utilisateur.
 */
import { downloadBlob } from '@/lib/download';
import { formatBytes, sanitizeFileName, stripExtension } from '@/lib/format';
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
  const doc = getDoc();
  if (!doc) throw new Error('Aucun document ouvert');
  const { sources } = useDocStore.getState();
  const primary = getPrimarySource();
  const info = FORMAT_INFO[settings.format];
  const fileName = `${sanitizeFileName(baseName || 'document')}${settings.fileSuffix ?? ''}.${info.ext}`;
  const revision = useDocStore.getState().revision;

  if (settings.format === 'markdown' || settings.format === 'json') {
    onProgress?.({ phase: 'Extraction de la structure', ratio: 0.3 });
    const { extractStructure, toMarkdown } = await import('./structured');
    const structure = await extractStructure(doc, primary);
    const content = settings.format === 'json' ? JSON.stringify(structure, null, 2) : toMarkdown(structure);
    onProgress?.({ phase: 'Terminé', ratio: 1 });
    const file = new File([content], fileName, { type: `${info.mime};charset=utf-8` });
    if (download) downloadBlob(file, fileName, file.type);
    useDocStore.setState({ exportedRevision: revision });
    const blocks = structure.pages.reduce((n, p) => n + p.blocks.length, 0);
    return { fileName, size: file.size, warnings: [], details: [`${blocks} blocs de texte extraits`], file };
  }

  onProgress?.({ phase: 'Chargement du moteur d’export', ratio: 0.01 });
  const { composePdf } = await import('./compose');
  const result = await composePdf(doc, sources, { settings, fileName, onProgress, signal, protect: delivery.protect });
  const file = new File([result.bytes as Uint8Array<ArrayBuffer>], fileName, { type: 'application/pdf' });
  if (download) downloadBlob(file, fileName, file.type);
  useDocStore.setState({ exportedRevision: revision });
  const details: string[] = [];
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
