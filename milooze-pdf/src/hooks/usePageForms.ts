import { useEffect, useState } from 'react';
import { viewportRect, widgetsFromAnnotations, type FormWidget, type PdfjsWidget } from '@/engine/forms';
import { getPage } from '@/engine/pdfjs';
import { useDocStore } from '@/state/documentStore';
import type { PageSourceRef } from '@/state/types';

const cache = new Map<string, Promise<FormWidget[]>>();

/** Champs de formulaire d'une page source (lus une fois par page). */
export function pageFormWidgets(sourceId: string, index: number): Promise<FormWidget[]> {
  const key = `${sourceId}:${index}`;
  let p = cache.get(key);
  if (!p) {
    p = (async () => {
      const page = await getPage(sourceId, index);
      const annotations = (await page.getAnnotations({ intent: 'display' })) as PdfjsWidget[];
      const viewport = page.getViewport({ scale: 1 });
      return widgetsFromAnnotations(annotations, (r) => viewportRect(viewport, r));
    })();
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return p;
}

/** Champs de formulaire d'une page (vide si la source n'a pas de formulaire). */
export function usePageForms(source: PageSourceRef | null): FormWidget[] {
  const hasForms = useDocStore((s) => (source ? !!s.sources[source.sourceId]?.info.hasForms : false));
  const [widgets, setWidgets] = useState<FormWidget[]>([]);
  const sourceId = source?.sourceId;
  const index = source?.index;
  useEffect(() => {
    setWidgets([]);
    if (!hasForms || sourceId === undefined || index === undefined) return;
    let alive = true;
    pageFormWidgets(sourceId, index).then(
      (w) => alive && setWidgets(w),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [hasForms, sourceId, index]);
  return widgets;
}
