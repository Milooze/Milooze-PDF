export const isMac =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

export const MOD_LABEL = isMac ? '⌘' : 'Ctrl';
export const ALT_LABEL = isMac ? '⌥' : 'Alt';
export const SHIFT_LABEL = isMac ? '⇧' : 'Maj';

/** Vrai si la cible clavier est un champ de saisie (on n'y intercepte pas les raccourcis simples). */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return !['checkbox', 'radio', 'range', 'button', 'submit', 'color'].includes(type);
  }
  return false;
}

export function modKey(e: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return isMac ? e.metaKey : e.ctrlKey;
}

export function formatShortcut(keys: string): string {
  return keys
    .split('+')
    .map((k) => {
      switch (k) {
        case 'Mod':
          return MOD_LABEL;
        case 'Shift':
          return SHIFT_LABEL;
        case 'Alt':
          return ALT_LABEL;
        case 'Space':
          return 'Espace';
        default:
          return k;
      }
    })
    .join(isMac ? '' : '+');
}
