import { memo, useMemo } from 'react';
import { brandingLayout, cssTopForBaseline, tokenContext } from '@/engine/branding';
import { useEnsureFonts, useFontVersion } from '@/hooks/useFontVersion';
import type { Branding, DocumentModel } from '@/state/types';
import { textCss } from './ElementView';

/** Image de marque en espace final (au-dessus de la page tournée / recadrée), en points. */
export const BrandingLayer = memo(function BrandingLayer({
  branding,
  doc,
  pageIndex,
  total,
  width,
  height,
  fileName,
}: {
  branding: Branding;
  doc: Pick<DocumentModel, 'title' | 'metadata'>;
  pageIndex: number;
  total: number;
  width: number;
  height: number;
  fileName: string;
}) {
  const fontVersion = useFontVersion();
  useEnsureFonts([
    { fontFamily: branding.fontFamily, fontWeight: 400, italic: false },
    ...(branding.watermark.enabled ? [{ fontFamily: branding.fontFamily, fontWeight: 700, italic: false }] : []),
  ]);
  const layout = useMemo(
    () =>
      brandingLayout(branding, tokenContext(pageIndex, total, doc, fileName), width, height, {
        bands: true,
        watermark: true,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [branding, pageIndex, total, doc.title, doc.metadata.author, width, height, fileName, fontVersion],
  );
  if (!layout.texts.length && !layout.lines.length) return null;
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      {layout.lines.map((l, i) => (
        <div
          key={`l${i}`}
          className="absolute"
          style={{ left: l.x1, top: l.y1 - l.width / 2, width: l.x2 - l.x1, height: l.width, background: l.color }}
        />
      ))}
      {layout.texts.map((t, i) => (
        <div
          key={`t${i}`}
          className="absolute whitespace-pre"
          style={{
            ...textCss(t.style),
            left: t.x,
            top: cssTopForBaseline({ ...t.style, lineHeight: 1 }, t.baseline),
            lineHeight: `${t.style.fontSize}px`,
            height: t.style.fontSize,
            opacity: t.opacity,
            transform: t.angle ? `rotate(${t.angle}deg)` : undefined,
            transformOrigin: t.angle ? `${t.cx - t.x}px ${t.cy - cssTopForBaseline({ ...t.style, lineHeight: 1 }, t.baseline)}px` : undefined,
          }}
        >
          {t.text}
        </div>
      ))}
    </div>
  );
});
