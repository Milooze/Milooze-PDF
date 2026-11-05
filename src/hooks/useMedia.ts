import { useSyncExternalStore } from 'react';

function subscribeMedia(query: string) {
  return (cb: () => void) => {
    if (typeof window === 'undefined' || !window.matchMedia) return () => undefined;
    const mq = window.matchMedia(query);
    mq.addEventListener('change', cb);
    return () => mq.removeEventListener('change', cb);
  };
}

function useMedia(query: string): boolean {
  return useSyncExternalStore(
    subscribeMedia(query),
    () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query).matches : false),
    () => false,
  );
}

/** Téléphone (portrait, ou paysage de faible hauteur) : interface mobile. */
export const MOBILE_QUERY = '(max-width: 767px), (pointer: coarse) and (max-height: 500px)';

export function useIsMobile(): boolean {
  return useMedia(MOBILE_QUERY);
}

/** Pointeur principal tactile (téléphone, tablette). */
export function useIsCoarse(): boolean {
  return useMedia('(pointer: coarse)');
}
