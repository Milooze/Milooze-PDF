/**
 * Saisie dans les formulaires PDF : valeurs gardées dans le modèle (historique,
 * annulation, sauvegarde du projet), écrites à l'export.
 */
import { formKey } from '@/engine/forms';
import { apply } from './commands';
import type { FormFieldValue } from './types';

function same(a: FormFieldValue | undefined, b: FormFieldValue | undefined): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => v === b[i]);
  return a === b;
}

/** Saisit la valeur d'un champ ; revenir à la valeur d'origine retire la saisie. */
export function setFormValue(sourceId: string, fieldName: string, value: FormFieldValue, original: FormFieldValue): void {
  const key = formKey(sourceId, fieldName);
  apply(
    `Remplir « ${fieldName.split('.').pop()} »`,
    (d) => {
      const values = (d.formValues ??= {});
      if (same(value, original)) delete values[key];
      else values[key] = Array.isArray(value) ? [...value] : value;
      if (!Object.keys(values).length) delete d.formValues;
    },
    `form:${key}`,
  );
}

/** Efface les saisies d'une source (ou de tout le document). */
export function clearFormValues(sourceId?: string): number {
  let count = 0;
  apply('Effacer les saisies du formulaire', (d) => {
    if (!d.formValues) return;
    for (const k of Object.keys(d.formValues)) {
      if (!sourceId || k.startsWith(`${sourceId}::`)) {
        delete d.formValues[k];
        count++;
      }
    }
    if (!Object.keys(d.formValues).length) delete d.formValues;
  });
  return count;
}
