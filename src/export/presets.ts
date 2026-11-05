import type { ExportPreset, ExportSettings } from '@/state/types';

export const DEFAULT_EXPORT_SETTINGS: ExportSettings = {
  format: 'pdf',
  quality: 'print',
  includeComments: true,
  includeMarkup: true,
  includeStamps: true,
  applyBranding: true,
  applyWatermark: true,
  ocrLanguage: 'fra',
  ocrAllPages: false,
  secureMasks: false,
  fileSuffix: '',
};

export const BUILT_IN_PRESETS: ExportPreset[] = [
  {
    id: 'official-report',
    name: 'Rapport officiel',
    description: 'Archivage PDF/A, en-têtes et numérotation, sans commentaires de relecture.',
    builtIn: true,
    settings: {
      ...DEFAULT_EXPORT_SETTINGS,
      quality: 'archive',
      includeComments: false,
      includeMarkup: false,
      includeStamps: true,
      applyBranding: true,
      applyWatermark: false,
      secureMasks: false,
      fileSuffix: '',
    },
  },
  {
    id: 'internal-draft',
    name: 'Brouillon interne',
    description: 'Léger pour le web, avec notes, surlignages, tampons et filigrane.',
    builtIn: true,
    settings: {
      ...DEFAULT_EXPORT_SETTINGS,
      quality: 'web',
      includeComments: true,
      includeMarkup: true,
      includeStamps: true,
      applyBranding: true,
      applyWatermark: true,
      fileSuffix: '_brouillon',
    },
  },
  {
    id: 'client-delivery',
    name: 'Livraison client',
    description: 'Document propre sans annotations ni filigrane ; texte masqué supprimé, pages caviardées rendues interrogeables par OCR.',
    builtIn: true,
    settings: {
      ...DEFAULT_EXPORT_SETTINGS,
      format: 'pdf-ocr',
      quality: 'print',
      includeComments: false,
      includeMarkup: false,
      includeStamps: false,
      applyBranding: true,
      applyWatermark: false,
      secureMasks: true,
      fileSuffix: '_final',
    },
  },
];

export const QUALITY_INFO: Record<ExportSettings['quality'], { label: string; description: string }> = {
  web: {
    label: 'Web',
    description: 'Flux compressés, images recompressées en JPEG ≤ 1600 px. Fichier léger pour l’e-mail et le web.',
  },
  print: {
    label: 'Impression',
    description: 'Images d’origine conservées, compatibilité maximale (PDF 1.7 sans flux d’objets).',
  },
  archive: {
    label: 'Archivage PDF/A-2b',
    description: 'Métadonnées XMP, profil sRGB incorporé, identifiant de document, polices incorporées.',
  },
};

export const FORMAT_INFO: Record<ExportSettings['format'], { label: string; description: string; ext: string; mime: string }> = {
  pdf: { label: 'PDF', description: 'Document PDF standard', ext: 'pdf', mime: 'application/pdf' },
  'pdf-ocr': {
    label: 'PDF interrogeable (OCR)',
    description: 'Ajoute une couche de texte invisible aux pages numérisées',
    ext: 'pdf',
    mime: 'application/pdf',
  },
  markdown: { label: 'Markdown', description: 'Titres, paragraphes et listes extraits', ext: 'md', mime: 'text/markdown' },
  json: { label: 'JSON structuré', description: 'Blocs, positions, styles et annotations', ext: 'json', mime: 'application/json' },
};
