import { useEffect, useMemo, useRef, useState } from 'react';
import { acquireErased, erasedKey, keyCovers, releaseErased, type ErasedPage } from '@/engine/erasedPreview';
import { useDocStore } from '@/state/documentStore';
import type { PageModel, PageSourceRef } from '@/state/types';

const NONE: ReadonlySet<string> = new Set();

export interface RenderSource {
  /** Page à rendre : la source d'origine, ou sa copie aux glyphes effacés. */
  source: PageSourceRef | null;
  /** Blocs effacés nativement dans `source` (leur masque devient inutile). */
  erased: ReadonlySet<string>;
}

/**
 * Source de rendu d'une page. Tant que l'aperçu effacé n'est pas prêt, le
 * précédent reste affiché s'il est encore valable (aucun bloc effacé n'a été
 * retiré), sinon la source d'origine avec ses masques.
 */
export function useRenderSource(page: PageModel): RenderSource {
  const key = erasedKey(page);
  const info = useDocStore((s) => (page.source ? s.sources[page.source.sourceId] : undefined));
  const [ready, setReady] = useState<{ key: string; page: ErasedPage | null } | null>(null);
  const pageRef = useRef(page);
  pageRef.current = page;
  /** Aperçu affiché : sa référence est gardée jusqu'à son remplacement. */
  const held = useRef<string | null>(null);

  const hold = (next: string | null) => {
    if (held.current && held.current !== next) releaseErased(held.current);
    held.current = next;
  };

  useEffect(() => {
    if (!key) {
      hold(null);
      return;
    }
    const handle = acquireErased(pageRef.current, info);
    if (!handle) return;
    let adopted = false;
    let alive = true;
    const adopt = (r: ErasedPage | null) => {
      if (!alive) return;
      adopted = true;
      if (held.current === handle.key) releaseErased(handle.key);
      else hold(handle.key);
      setReady({ key: handle.key, page: r });
    };
    const now = handle.peek();
    if (now !== undefined) adopt(now);
    else void handle.entry.then(adopt);
    return () => {
      alive = false;
      if (!adopted) releaseErased(handle.key);
    };
  }, [key, info]);

  useEffect(() => () => hold(null), []);

  return useMemo(() => {
    if (!key || !ready?.page) return { source: page.source, erased: NONE };
    if (ready.key === key || keyCovers(key, ready.key)) return { source: ready.page.source, erased: ready.page.erased };
    return { source: page.source, erased: NONE };
  }, [key, ready, page.source]);
}
