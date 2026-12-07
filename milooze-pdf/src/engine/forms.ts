/**
 * Formulaires PDF (AcroForm) : champs lus par pdf.js pour l'affichage et la
 * saisie, valeurs gardées dans le modèle (annulables), écrites à l'export par
 * pdf-lib dans le PDF d'origine avant la copie de ses pages ; le formulaire
 * reste remplissable dans le fichier exporté, ou est figé si demandé.
 */
import {
  PDFArray,
  PDFCheckBox,
  PDFDict,
  PDFDropdown,
  PDFName,
  PDFObjectCopier,
  PDFOptionList,
  PDFRadioGroup,
  PDFRef,
  PDFTextField,
  type PDFDocument,
  type PDFPage,
} from 'pdf-lib';
import type { FormFieldValue, Rect } from '@/state/types';

export type FormWidgetKind = 'text' | 'checkbox' | 'radio' | 'combo' | 'list';

/** Un emplacement de champ sur une page (un champ peut en avoir plusieurs). */
export interface FormWidget {
  /** Identifiant de l'annotation (unique dans la page). */
  id: string;
  fieldName: string;
  kind: FormWidgetKind;
  /** Zone dans l'espace de base de la page (y vers le bas). */
  rect: Rect;
  /** Valeur dans le PDF d'origine. */
  value: FormFieldValue;
  /** Case / bouton radio : valeur « coché » de ce widget. */
  onValue?: string;
  options?: { value: string; label: string }[];
  multiline: boolean;
  multiSelect: boolean;
  readOnly: boolean;
  maxLen: number;
  /** Corps de la police d'affichage (0 : automatique). */
  fontSize: number;
  color: string;
  align: 'left' | 'center' | 'right';
}

/** Annotation telle que la décrit pdf.js (`page.getAnnotations()`). */
export interface PdfjsWidget {
  id: string;
  annotationType: number;
  fieldType?: string;
  fieldName?: string;
  fieldValue?: unknown;
  rect: number[];
  readOnly?: boolean;
  hidden?: boolean;
  multiLine?: boolean;
  checkBox?: boolean;
  radioButton?: boolean;
  pushButton?: boolean;
  exportValue?: string;
  buttonValue?: string;
  options?: { exportValue: string; displayValue: string }[];
  combo?: boolean;
  multiSelect?: boolean;
  maxLen?: number;
  textAlignment?: number | null;
  defaultAppearanceData?: { fontSize?: number; fontColor?: ArrayLike<number> };
}

const WIDGET = 20;
const hex2 = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0').toUpperCase();

/**
 * Widgets remplissables d'une page à partir des annotations pdf.js.
 * `toBase` convertit un rectangle PDF [x1, y1, x2, y2] en zone de l'espace de base.
 */
export function widgetsFromAnnotations(annotations: PdfjsWidget[], toBase: (r: number[]) => Rect): FormWidget[] {
  const out: FormWidget[] = [];
  for (const a of annotations) {
    if (a.annotationType !== WIDGET || a.hidden || !a.fieldName || !a.rect) continue;
    let kind: FormWidgetKind | null = null;
    let value: FormFieldValue = '';
    if (a.fieldType === 'Tx') {
      kind = 'text';
      value = typeof a.fieldValue === 'string' ? a.fieldValue : '';
    } else if (a.fieldType === 'Btn' && a.checkBox) {
      kind = 'checkbox';
      value = typeof a.fieldValue === 'string' && a.fieldValue !== 'Off' && a.fieldValue !== '';
    } else if (a.fieldType === 'Btn' && a.radioButton) {
      kind = 'radio';
      value = typeof a.fieldValue === 'string' && a.fieldValue !== 'Off' ? a.fieldValue : '';
    } else if (a.fieldType === 'Ch') {
      kind = a.combo ? 'combo' : 'list';
      const v = Array.isArray(a.fieldValue) ? a.fieldValue.map(String) : typeof a.fieldValue === 'string' ? [a.fieldValue] : [];
      value = kind === 'combo' ? (v[0] ?? '') : v;
    }
    if (!kind) continue;
    const c = a.defaultAppearanceData?.fontColor;
    const color = c && c.length >= 3 ? `#${hex2(c[0])}${hex2(c[1])}${hex2(c[2])}` : '#000000';
    out.push({
      id: a.id,
      fieldName: a.fieldName,
      kind,
      rect: toBase(a.rect),
      value,
      onValue: kind === 'checkbox' ? (a.exportValue ?? 'Yes') : kind === 'radio' ? a.buttonValue : undefined,
      options: a.options?.map((o) => ({ value: o.exportValue, label: o.displayValue || o.exportValue })),
      multiline: !!a.multiLine,
      multiSelect: !!a.multiSelect,
      readOnly: !!a.readOnly,
      maxLen: a.maxLen ?? 0,
      fontSize: a.defaultAppearanceData?.fontSize ?? 0,
      color,
      align: a.textAlignment === 1 ? 'center' : a.textAlignment === 2 ? 'right' : 'left',
    });
  }
  return out;
}

/** Rectangle PDF [x1, y1, x2, y2] → zone d'un viewport pdf.js (y vers le bas, rotation comprise). */
export function viewportRect(vp: { convertToViewportPoint(x: number, y: number): number[] }, r: number[]): Rect {
  const [ax, ay] = vp.convertToViewportPoint(r[0], r[1]);
  const [bx, by] = vp.convertToViewportPoint(r[2], r[3]);
  return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
}

/** Corps d'affichage d'un champ texte : celui du PDF s'il est raisonnable, sinon ajusté à la hauteur. */
export function displayFontSize(w: Pick<FormWidget, 'fontSize' | 'rect' | 'multiline'> & { kind?: FormWidgetKind }): number {
  // Liste : plusieurs lignes visibles, corps de lecture.
  if (w.kind === 'list') return Math.min(w.fontSize > 0 ? w.fontSize : 11, 12);
  const fit = w.multiline ? 10 : Math.min(12, Math.max(6, w.rect.h * 0.62));
  if (w.fontSize > 0 && w.fontSize <= (w.multiline ? 18 : w.rect.h * 0.85)) return w.fontSize;
  return fit;
}

/** Clé d'une valeur saisie : source + nom complet du champ. */
export function formKey(sourceId: string, fieldName: string): string {
  return `${sourceId}::${fieldName}`;
}

/** Valeurs saisies d'une source (nom du champ → valeur). */
export function valuesForSource(all: Record<string, FormFieldValue> | undefined, sourceId: string): Map<string, FormFieldValue> {
  const out = new Map<string, FormFieldValue>();
  const prefix = `${sourceId}::`;
  for (const [k, v] of Object.entries(all ?? {})) if (k.startsWith(prefix)) out.set(k.slice(prefix.length), v);
  return out;
}

/* ------------------------------------------------------------------ */
/* Écriture (export)                                                   */
/* ------------------------------------------------------------------ */

export interface FillReport {
  filled: number;
  /** Champs introuvables ou valeurs refusées. */
  problems: string[];
}

/**
 * Écrit les valeurs dans le formulaire d'un PDF (pdf-lib) et régénère les
 * apparences des seuls champs modifiés ; `flatten` fige ensuite le formulaire
 * (contenu de page, plus de champs).
 */
export function fillForm(doc: PDFDocument, values: Map<string, FormFieldValue>, opts: { flatten?: boolean } = {}): FillReport {
  const report: FillReport = { filled: 0, problems: [] };
  if (!values.size && !opts.flatten) return report;
  let form;
  try {
    form = doc.getForm();
  } catch {
    return report;
  }
  for (const [name, value] of values) {
    const field = form.getFieldMaybe(name);
    if (!field) {
      report.problems.push(`Champ « ${name} » introuvable`);
      continue;
    }
    try {
      if (field instanceof PDFTextField) {
        const text = Array.isArray(value) ? value.join(', ') : String(value === true ? 'X' : value === false ? '' : value);
        const max = field.getMaxLength();
        field.setText(max !== undefined && text.length > max ? text.slice(0, max) : text);
      } else if (field instanceof PDFCheckBox) {
        if (value === true || (typeof value === 'string' && value && value !== 'Off')) field.check();
        else field.uncheck();
      } else if (field instanceof PDFRadioGroup) {
        if (typeof value === 'string' && value) field.select(value);
        else field.clear();
      } else if (field instanceof PDFDropdown) {
        const v = Array.isArray(value) ? value : value ? [String(value)] : [];
        if (v.length) field.select(v[0], !field.getOptions().includes(v[0]));
        else field.clear();
      } else if (field instanceof PDFOptionList) {
        const v = Array.isArray(value) ? value : value ? [String(value)] : [];
        if (v.length) field.select(v);
        else field.clear();
      } else continue;
      report.filled++;
    } catch (err) {
      report.problems.push(`Champ « ${name} » : ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  try {
    form.updateFieldAppearances();
  } catch {
    // Caractère hors de la police standard : le lecteur régénère l'apparence.
    form.acroForm.dict.set(PDFName.of('NeedAppearances'), doc.context.obj(true));
  }
  if (opts.flatten) {
    try {
      form.flatten();
    } catch (err) {
      report.problems.push(`Formulaire non figé : ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return report;
}

/**
 * Retire la référence de page (/P) des annotations d'un document avant la
 * copie de ses pages : sinon la copie suit /P et duplique chaque page (contenu
 * compris) en objet orphelin, et les lecteurs ne retrouvent plus la page des
 * champs. `attachAnnotationPages` la rétablit sur les pages copiées.
 */
export function detachAnnotationPages(doc: PDFDocument): void {
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of('Annots'));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = doc.context.lookup(annots.get(i));
      if (a instanceof PDFDict) a.delete(PDFName.of('P'));
    }
  }
}

/** Rétablit la référence de page (/P) des annotations des pages exportées. */
export function attachAnnotationPages(out: PDFDocument, pages: PDFPage[]): void {
  for (const page of pages) {
    const annots = page.node.lookup(PDFName.of('Annots'));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = out.context.lookup(annots.get(i));
      if (a instanceof PDFDict) a.set(PDFName.of('P'), page.ref);
    }
  }
}

/**
 * Rattache au document exporté les champs des pages copiées : sans
 * dictionnaire /AcroForm dans le catalogue, les champs ne sont plus
 * remplissables. Les ressources du formulaire d'origine (polices /DR,
 * apparence par défaut /DA) sont recopiées.
 */
export function rebuildAcroForm(out: PDFDocument, pages: PDFPage[], sources: PDFDocument[]): number {
  const ctx = out.context;
  const roots = new Map<string, PDFRef>();
  for (const page of pages) {
    const annots = page.node.lookup(PDFName.of('Annots'));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const ref = annots.get(i);
      if (!(ref instanceof PDFRef)) continue;
      const widget = ctx.lookup(ref);
      if (!(widget instanceof PDFDict)) continue;
      const sub = widget.get(PDFName.of('Subtype'));
      if (!(sub instanceof PDFName) || sub.asString() !== '/Widget') continue;
      // Remonte jusqu'au champ racine (sans /Parent).
      let rootRef: PDFRef = ref;
      let dict: PDFDict = widget;
      for (let depth = 0; depth < 16; depth++) {
        const parent: unknown = dict.get(PDFName.of('Parent'));
        if (!(parent instanceof PDFRef)) break;
        const pd: unknown = ctx.lookup(parent);
        if (!(pd instanceof PDFDict)) break;
        rootRef = parent;
        dict = pd;
      }
      roots.set(rootRef.toString(), rootRef);
    }
  }
  if (!roots.size) return 0;
  const acro = ctx.obj({ Fields: [...roots.values()] }) as PDFDict;
  // Apparence par défaut et polices du premier formulaire source qui en a.
  for (const src of sources) {
    const srcAcro = src.catalog.lookup(PDFName.of('AcroForm'));
    if (!(srcAcro instanceof PDFDict)) continue;
    const copier = PDFObjectCopier.for(src.context, ctx);
    for (const key of ['DA', 'DR', 'Q', 'NeedAppearances']) {
      const v = srcAcro.get(PDFName.of(key));
      if (v !== undefined && !acro.has(PDFName.of(key))) acro.set(PDFName.of(key), copier.copy(v));
    }
  }
  out.catalog.set(PDFName.of('AcroForm'), ctx.register(acro));
  return roots.size;
}
