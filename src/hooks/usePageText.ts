import { useEffect, useState } from 'react';
import { extractPageText, type PageText } from '@/engine/text';
import type { PageSourceRef } from '@/state/types';

/** Texte structuré d'une page source (null pendant le chargement ou pour une page vierge). */
export function usePageText(source: PageSourceRef | null, enabled = true): PageText | null {
  const [text, setText] = useState<PageText | null>(null);
  const sourceId = source?.sourceId;
  const index = source?.index;
  useEffect(() => {
    setText(null);
    if (!enabled || sourceId === undefined || index === undefined) return;
    let alive = true;
    extractPageText(sourceId, index).then(
      (t) => alive && setText(t),
      () => alive && setText({ fragments: [], lines: [], blocks: [], charCount: 0 }),
    );
    return () => {
      alive = false;
    };
  }, [sourceId, index, enabled]);
  return text;
}
