import { diffWordsWithSpace } from 'diff';

export interface ExcerptPart {
  text: string;
  kind: 'same' | 'removed' | 'added';
}

/**
 * Extrait lisible d'une modification : les mots supprimés et ajoutés, avec un
 * peu de contexte autour, au lieu du début du bloc (où la correction n'est
 * souvent pas visible).
 */
export function changeExcerpt(before: string, after: string, context = 28, max = 220): ExcerptPart[] {
  const flat = (s: string) => s.replace(/\s+/g, ' ');
  const parts = diffWordsWithSpace(flat(before), flat(after)).map((p) => ({ text: p.value, kind: p.added ? 'added' : p.removed ? 'removed' : 'same' }) as ExcerptPart);
  const changed = parts.map((p, i) => (p.kind === 'same' ? -1 : i)).filter((i) => i >= 0);
  if (!changed.length) return [{ text: flat(after).slice(0, max), kind: 'same' }];
  const first = changed[0];
  const last = changed[changed.length - 1];
  const out: ExcerptPart[] = [];
  let length = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (i < first) {
      // Contexte avant la première modification : la fin seulement.
      if (i === first - 1) out.push({ text: (p.text.length > context ? '…' : '') + p.text.slice(-context), kind: 'same' });
      continue;
    }
    if (i > last) {
      if (i === last + 1) out.push({ text: p.text.slice(0, context) + (p.text.length > context ? '…' : ''), kind: 'same' });
      break;
    }
    // Entre deux modifications éloignées : le milieu est abrégé.
    const text = p.kind === 'same' && p.text.length > context * 2 ? `${p.text.slice(0, context)} … ${p.text.slice(-context)}` : p.text;
    if (length + text.length > max) {
      out.push({ text: `${text.slice(0, Math.max(0, max - length))}…`, kind: p.kind });
      break;
    }
    out.push({ text, kind: p.kind });
    length += text.length;
  }
  return out;
}
