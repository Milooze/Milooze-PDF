import { memo, useCallback, useState } from 'react';
import { useRenderSource } from '@/hooks/useErasedPage';
import { croppedSize, finalSize, rotationCss } from '@/engine/geometry';
import type { Branding, DocumentModel, PageModel } from '@/state/types';
import { BrandingLayer } from './BrandingLayer';
import { ElementsLayer } from './ElementView';
import { ThumbCanvas } from './PageCanvas';

/** Miniature fidèle d'une page (rendu, éléments, recadrage, rotation, image de marque). */
export const PageThumb = memo(function PageThumb({
  page,
  width,
  pageIndex,
  total,
  branding,
  docMeta,
  fileName,
}: {
  page: PageModel;
  width: number;
  pageIndex: number;
  total: number;
  branding: Branding;
  docMeta: Pick<DocumentModel, 'title' | 'metadata'>;
  fileName: string;
}) {
  const final = finalSize(page);
  const crop = croppedSize(page);
  const scale = width / final.w;
  const render = useRenderSource(page);
  const [drawn, setDrawn] = useState<string | null>(null);
  const onRendered = useCallback((s: { sourceId: string }) => setDrawn(s.sourceId), []);
  const erased = drawn !== null && drawn === render.source?.sourceId ? render.erased : undefined;
  return (
    <div className="relative overflow-hidden bg-white" style={{ width: final.w * scale, height: final.h * scale }}>
      <div
        className="absolute top-0 left-0 overflow-hidden"
        style={{ width: crop.w * scale, height: crop.h * scale, transform: rotationCss(page.rotation, crop.w, crop.h, scale), transformOrigin: '0 0' }}
      >
        <div className="absolute" style={{ left: -page.crop.left * scale, top: -page.crop.top * scale, width: page.width * scale, height: page.height * scale }}>
          <ThumbCanvas source={render.source} width={page.width} height={page.height} displayWidth={page.width * scale} onRendered={onRendered} />
          <div className="absolute top-0 left-0 origin-top-left" style={{ width: page.width, height: page.height, transform: `scale(${scale})` }}>
            <ElementsLayer elements={page.elements} erased={erased} pageScale={page.scale} />
          </div>
        </div>
      </div>
      <div className="pointer-events-none absolute top-0 left-0 origin-top-left" style={{ width: final.w, height: final.h, transform: `scale(${scale})` }}>
        <BrandingLayer branding={branding} doc={docMeta} pageIndex={pageIndex} total={total} width={final.w} height={final.h} fileName={fileName} />
      </div>
    </div>
  );
});
