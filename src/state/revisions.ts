/**
 * Couche delta du texte : chaque bloc garde l'historique de ses versions
 * (texte d'origine du PDF, retouches humaines, propositions de Claude
 * acceptées) et la provenance de sa dernière modification. Les fonctions
 * agissent sur un brouillon Immer, dans la même entrée d'historique que la
 * modification du texte : annuler retire aussi la révision.
 */
import type { TextElement, TextRevision } from './types';

/** Une frappe continue du même auteur prolonge la révision en cours. */
const MERGE_WINDOW_MS = 5 * 60 * 1000;

export const ORIGINAL_AUTHOR = 'PDF d’origine';

export function originalRevision(text: string, at = Date.now()): TextRevision {
  return { text, at, author: ORIGINAL_AUTHOR, source: 'original' };
}

/**
 * Consigne la version courante du texte (`el.text`). Une saisie humaine
 * prolonge la dernière révision humaine récente du même auteur ; une
 * révision IA crée toujours une entrée.
 */
export function noteRevision(
  el: Pick<TextElement, 'text' | 'revisions' | 'provenance' | 'origin'>,
  source: 'human' | 'ai',
  meta: { author: string; model?: string; instruction?: string },
  at = Date.now(),
): void {
  if (!el.revisions) el.revisions = el.origin ? [originalRevision(el.origin.originalText, at)] : [];
  const list = el.revisions;
  const last = list[list.length - 1];
  if (last && last.text === el.text && last.source === source) return;
  if (
    source === 'human' &&
    last?.source === 'human' &&
    last.author === meta.author &&
    !meta.instruction &&
    !last.instruction &&
    at - last.at < MERGE_WINDOW_MS
  ) {
    last.text = el.text;
    last.at = at;
  } else {
    list.push({
      text: el.text,
      at,
      author: meta.author,
      source,
      ...(meta.model ? { model: meta.model } : {}),
      ...(meta.instruction ? { instruction: meta.instruction } : {}),
    });
  }
  el.provenance = { source, at, ...(source === 'ai' && meta.model ? { model: meta.model } : {}) };
}

/** Le bloc diffère-t-il du texte d'origine ? */
export function isModified(el: TextElement): boolean {
  return !!el.origin && el.origin.originalText !== el.text;
}

/** Bilan des modifications d'un ensemble de blocs (panneau de revue). */
export function revisionStats(elements: TextElement[]): { modified: number; ai: number; human: number } {
  let modified = 0;
  let ai = 0;
  let human = 0;
  for (const el of elements) {
    if (!isModified(el) && !(el.revisions?.length && !el.origin)) continue;
    modified++;
    if (el.provenance?.source === 'ai') ai++;
    else human++;
  }
  return { modified, ai, human };
}
