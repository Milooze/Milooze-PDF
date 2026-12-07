import { useEffect, useState } from 'react';
import { ensureFontLoaded, isFontLoaded, onFontLoaded } from '@/engine/fonts';
import type { FontFamilyId } from '@/state/types';

let version = 0;
const subscribers = new Set<(v: number) => void>();
onFontLoaded(() => {
  version++;
  subscribers.forEach((s) => s(version));
});

/** Re-rend le composant quand une police de document finit de charger. */
export function useFontVersion(): number {
  const [v, setV] = useState(version);
  useEffect(() => {
    subscribers.add(setV);
    return () => {
      subscribers.delete(setV);
    };
  }, []);
  return v;
}

/** Demande le chargement des polices utilisées (sans bloquer le rendu). */
export function useEnsureFonts(styles: { fontFamily: FontFamilyId; fontWeight: number; italic: boolean }[]): void {
  const key = styles.map((s) => `${s.fontFamily}:${s.fontWeight}:${s.italic}`).join('|');
  useEffect(() => {
    for (const s of styles) {
      if (!isFontLoaded(s.fontFamily, s.fontWeight, s.italic)) {
        ensureFontLoaded(s.fontFamily, s.fontWeight, s.italic).catch(() => undefined);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}
