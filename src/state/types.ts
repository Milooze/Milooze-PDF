/**
 * Modèle de document immuable de Milooze PDF.
 *
 * Conventions géométriques :
 *  - toutes les longueurs sont en points PDF (1/72 de pouce) ;
 *  - l'« espace de base » d'une page est son affichage d'origine (rotation
 *    /Rotate du PDF source incluse), origine en haut à gauche, y vers le bas ;
 *  - la rotation utilisateur et le recadrage s'appliquent par-dessus l'espace
 *    de base : les éléments restent attachés au contenu quand on tourne la page.
 */

export type Rotation = 0 | 90 | 180 | 270;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Margins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** Familles livrées avec l'application (fichiers TrueType embarqués). */
export type BuiltinFontFamilyId =
  | 'inter'
  | 'arimo'
  | 'carlito'
  | 'roboto'
  | 'open-sans'
  | 'lato'
  | 'tinos'
  | 'caladea'
  | 'source-serif'
  | 'cousine'
  | 'jetbrains-mono';
/**
 * Police incorporée dans un PDF source, réutilisée telle quelle :
 * `pdf:<source>:<numéro-génération de l'objet>:<famille de repli>`.
 */
export type PdfFontFamilyId = `pdf:${string}`;
export type FontFamilyId = BuiltinFontFamilyId | PdfFontFamilyId;
export type FontWeight = 400 | 500 | 600 | 700;
export type TextAlign = 'left' | 'center' | 'right';

export interface TextStyle {
  fontFamily: FontFamilyId;
  fontWeight: FontWeight;
  italic: boolean;
  /** Corps en points. */
  fontSize: number;
  /** Interlignage, multiple du corps. */
  lineHeight: number;
  /** Approche (espacement des lettres), en points. */
  letterSpacing: number;
  color: string;
  align: TextAlign;
}

/**
 * Segment de texte riche : `length` caractères (unités UTF-16) consécutifs du
 * texte de l'élément, avec les seuls attributs qui diffèrent du style de base
 * (couleur, graisse, italique, famille, corps relatif). La somme des longueurs
 * est égale à la longueur du texte.
 */
export interface TextRun {
  length: number;
  color?: string;
  fontWeight?: FontWeight;
  italic?: boolean;
  fontFamily?: FontFamilyId;
  /** Corps relatif au corps de base (1,107 = 6,2 pt pour une base à 5,6 pt). */
  fontScale?: number;
  /** Approche propre au segment (pt) : largeur exacte de chaque ligne d'origine. */
  letterSpacing?: number;
  /** Décalage de la ligne de base (exposant > 0, indice < 0), en multiple du corps de base. */
  rise?: number;
}

interface ElementBase {
  id: string;
  rect: Rect;
  createdAt: number;
  author: string;
  locked?: boolean;
}

export interface TextMask {
  enabled: boolean;
  color: string;
  rect: Rect;
}

/** Une version du texte d'un bloc (couche delta : original, retouches humaines ou IA). */
export interface TextRevision {
  text: string;
  at: number;
  author: string;
  source: 'original' | 'human' | 'ai';
  /** Modèle Claude ayant proposé la version (source `ai`). */
  model?: string;
  instruction?: string;
  /** Segments de style de cette version. */
  runs?: TextRun[];
}

/**
 * Bloc de texte, nouveau ou remplaçant un bloc du PDF source (via `origin`).
 * L'ensemble des blocs à `origin` forme la couche delta du document : le PDF
 * source n'est jamais modifié, l'export efface les glyphes d'origine dans le
 * flux de contenu puis écrit le nouveau texte.
 */
export interface TextElement extends ElementBase {
  type: 'text';
  text: string;
  style: TextStyle;
  /** Styles par segment (couleurs, gras, tailles du PDF d'origine) ; absent : style uniforme. */
  runs?: TextRun[];
  /** Zone du texte d'origine ; aplat de repli quand l'effacement natif échoue. */
  mask: TextMask | null;
  /**
   * Façon de cacher le texte d'origine : `native` efface les glyphes dans le
   * flux de contenu (défaut), `cover` le recouvre d'un aplat.
   */
  erase?: 'native' | 'cover';
  /** Dernière modification : humaine ou proposée par Claude. */
  provenance?: { source: 'human' | 'ai'; model?: string; at: number };
  /** Historique des versions du bloc (la première est le texte d'origine). */
  revisions?: TextRevision[];
  /**
   * Cellule de tableau : le texte reste dans la largeur de sa colonne en se
   * resserrant (approche, puis corps) ; valeurs d'origine pour y revenir.
   */
  cellFit?: { letterSpacing: number; fontSize: number };
  /**
   * Écoulement : texte déplacé de `dy` points sous sa position d'origine
   * (suite d'un bloc qui a grandi) et place gagnée en dessous (`grow`).
   */
  flow?: { dy: number; grow: number };
  origin: {
    /** Indices des fragments de texte pdf.js remplacés. */
    itemIndices: number[];
    originalText: string;
    /** Segments de style d'origine (restauration à l'identique). */
    originalRuns?: TextRun[];
    /** Le bloc d'origine mélangeait plusieurs polices ou graisses. */
    mixedStyles?: boolean;
  } | null;
}

export type MarkupKind = 'highlight' | 'underline' | 'strike';

export interface MarkupElement extends ElementBase {
  type: 'markup';
  kind: MarkupKind;
  /** Sous-rectangles normalisés (0–1) dans `rect`, un par ligne de texte. */
  parts: Rect[];
  color: string;
  opacity: number;
}

export interface NoteElement extends ElementBase {
  type: 'note';
  text: string;
  color: string;
  resolved: boolean;
}

export type StampPreset = 'approved' | 'review' | 'ai' | 'confidential' | 'custom';

export interface StampElement extends ElementBase {
  type: 'stamp';
  preset: StampPreset;
  label: string;
  color: string;
  showMeta: boolean;
  /** Date ISO figée à la pose du tampon. */
  date: string;
}

export interface InkStroke {
  /** Points normalisés (0–1) dans `rect`. */
  points: [number, number][];
  /** Pression du stylet (0–1) par point : trait à largeur variable (S-Pen, Apple Pencil…). */
  pressures?: number[];
}

export interface InkElement extends ElementBase {
  type: 'ink';
  strokes: InkStroke[];
  color: string;
  width: number;
  opacity: number;
  signature: boolean;
}

export interface ImageElement extends ElementBase {
  type: 'image';
  dataUrl: string;
  mime: 'image/png' | 'image/jpeg';
  naturalWidth: number;
  naturalHeight: number;
  opacity: number;
}

export interface ShapeElement extends ElementBase {
  type: 'shape';
  fill: string;
  fillOpacity: number;
  stroke: string | null;
  strokeWidth: number;
  /** Contour en nuage de révision (plans) au lieu d'un rectangle. */
  cloud?: boolean;
}

export type MeasureUnit = 'mm' | 'cm' | 'm';

/** Échelle de mesure d'une page (plan) : millimètres réels par point PDF. */
export interface PageScale {
  mmPerPt: number;
  unit: MeasureUnit;
  /** « 1:50 », « Étalonnée (≈ 1:48,6) ». */
  label: string;
}

/** Mesure posée sur la page : distance (segment) ou surface (polygone). */
export interface MeasureElement extends ElementBase {
  type: 'measure';
  kind: 'distance' | 'area';
  /** Points normalisés (0–1) dans `rect`. */
  points: [number, number][];
  color: string;
}

/** Cible d'un lien : adresse web (ou courriel) ou page du document. */
export type LinkTarget = { kind: 'url'; url: string } | { kind: 'page'; pageId: string };

/** Zone cliquable (annotation /Link à l'export). */
export interface LinkElement extends ElementBase {
  type: 'link';
  target: LinkTarget;
}

export type PageElement =
  | TextElement
  | MarkupElement
  | NoteElement
  | StampElement
  | InkElement
  | ImageElement
  | ShapeElement
  | MeasureElement
  | LinkElement;

export type ElementType = PageElement['type'];

export type PageStatus = 'draft' | 'review' | 'approved';

export interface PageSourceRef {
  sourceId: string;
  /** Index 0 de la page dans le PDF source. */
  index: number;
}

export interface PageModel {
  id: string;
  source: PageSourceRef | null;
  /** Dimensions de l'espace de base (avant rotation utilisateur et recadrage). */
  width: number;
  height: number;
  rotation: Rotation;
  crop: Margins;
  status: PageStatus;
  label: string | null;
  elements: PageElement[];
  /** Échelle des mesures (plans) ; absente : 1:1 (dimensions du papier). */
  scale?: PageScale;
}

export interface BandContent {
  enabled: boolean;
  left: string;
  center: string;
  right: string;
}

export type PageNumberPosition = 'bottom-left' | 'bottom-center' | 'bottom-right' | 'top-right';

export interface Branding {
  header: BandContent;
  footer: BandContent;
  pageNumbers: {
    enabled: boolean;
    format: string;
    position: PageNumberPosition;
  };
  watermark: {
    enabled: boolean;
    text: string;
    opacity: number;
    color: string;
    fontSize: number;
    angle: number;
    tiled: boolean;
  };
  fontFamily: FontFamilyId;
  fontSize: number;
  color: string;
  margin: number;
  skipFirstPage: boolean;
  dividers: boolean;
}

export interface DocumentMetadata {
  author: string;
  subject: string;
  keywords: string;
}

/** Valeur d'un champ de formulaire : texte, case cochée, choix (un ou plusieurs). */
export type FormFieldValue = string | boolean | string[];

export interface DocumentModel {
  title: string;
  pages: PageModel[];
  branding: Branding;
  metadata: DocumentMetadata;
  /** Champs de formulaire remplis (clé : `source::nom complet du champ`). */
  formValues?: Record<string, FormFieldValue>;
  /** Signets (plan du document), repris du PDF source puis modifiables. */
  bookmarks?: Bookmark[];
}

export interface Bookmark {
  id: string;
  title: string;
  pageId: string;
  /** Position dans la page (points depuis le haut) ; absente : page entière. */
  top?: number;
  children?: Bookmark[];
}

/* ------------------------------------------------------------------ */
/* Sources PDF (immuables, hors historique)                             */
/* ------------------------------------------------------------------ */

export interface SourcePageInfo {
  width: number;
  height: number;
  /** Boîte visible (CropBox ∩ MediaBox) en espace utilisateur PDF. */
  view: [number, number, number, number];
  rotate: Rotation;
}

export interface PdfInfo {
  title: string | null;
  author: string | null;
  producer: string | null;
  creator: string | null;
  pdfVersion: string | null;
  /** Origine probable (générateur IA, moteur d'export…). */
  generator: string | null;
  outputIntent: string | null;
  nonEmbeddedFonts: string[];
  hasForms: boolean;
  /** Inspection pdf-lib terminée. */
  inspected: boolean;
}

export interface SourceDoc {
  id: string;
  name: string;
  size: number;
  pageCount: number;
  pages: SourcePageInfo[];
  encrypted: boolean;
  /** pdf-lib peut réécrire le fichier (sinon l'export recompose les pages en image). */
  editable: boolean;
  primary: boolean;
  info: PdfInfo;
  importedAt: number;
}

/* ------------------------------------------------------------------ */
/* Export                                                              */
/* ------------------------------------------------------------------ */

export type ExportFormat = 'pdf' | 'pdf-ocr' | 'markdown' | 'json';
export type ExportQuality = 'web' | 'print' | 'archive';

export interface ExportSettings {
  format: ExportFormat;
  quality: ExportQuality;
  includeComments: boolean;
  includeMarkup: boolean;
  includeStamps: boolean;
  applyBranding: boolean;
  applyWatermark: boolean;
  ocrLanguage: 'fra' | 'eng' | 'fra+eng';
  ocrAllPages: boolean;
  /** Recompose en image les pages masquées : le texte caché disparaît réellement du fichier. */
  secureMasks: boolean;
  /** Fige les formulaires (valeurs intégrées à la page, plus de champs modifiables). */
  flattenForms?: boolean;
  fileSuffix: string;
}

export interface ExportPreset {
  id: string;
  name: string;
  description: string;
  builtIn: boolean;
  settings: ExportSettings;
}
