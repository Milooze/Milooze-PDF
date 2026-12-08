import { useEffect, useState } from 'react';
import { ocrKey, useOcrText } from '@/engine/ocrText';
import { extractPageText, type PageText } from '@/engine/text';
import type { PageSourceRef } from '@/state/types';

/** En deçà de ce nombre de caractères, la couche texte est jugée absente (page scannée). */
export const THIN_TEXT_LAYER = 20;

/**
 * Texte structuré d'une page source (null pendant le chargement ou pour une
 * page vierge). Sur une page sans couche texte, les blocs reconnus par l'OCR
 * (à la demande) prennent le relais.
 */
export function usePageText(source: PageSourceRef | null, enabled = true): PageText | null {
  const [text, setText] = useState<PageText | null>(null);
  const sourceId = source?.sourceId;
  const index = source?.index;
  const ocr = useOcrText((s) => (sourceId !== undefined && index !== undefined ? s.pages[ocrKey(sourceId, index)] : undefined));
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
  if (ocr && text && text.charCount < THIN_TEXT_LAYER) return ocr;
  return text;
}
