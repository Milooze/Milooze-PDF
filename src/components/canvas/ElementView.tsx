import { MessageSquareText } from 'lucide-react';
import { memo, useMemo } from 'react';
import { cssTopForBaseline, stampLayout } from '@/engine/branding';
import { cssFontStack } from '@/engine/fonts';
import { denormalizeRect } from '@/engine/geometry';
import { inkPaths } from '@/engine/ink';
import { layoutText } from '@/engine/textLayout';
import { useEnsureFonts, useFontVersion } from '@/hooks/useFontVersion';
import type { PageElement, TextElement, TextStyle } from '@/state/types';

export function textCss(style: TextStyle): React.CSSProperties {
  return {
    fontFamily: cssFontStack(style.fontFamily),
    fontWeight: style.fontWeight,
    fontStyle: style.italic ? 'italic' : 'normal',
    fontSize: style.fontSize,
    letterSpacing: style.letterSpacing,
    color: style.color,
    // Mêmes réglages que l'export (HarfBuzz) : crénage, ligatures et
    // alternances contextuelles, ligatures désactivées dès qu'une approche est
    // appliquée (comme les navigateurs).
    fontKerning: 'normal',
    fontVariantLigatures: style.letterSpacing === 0 ? 'common-ligatures contextual' : 'none',
    fontFeatureSettings: 'normal',
    fontSynthesis: 'none',
    textRendering: 'optimizeLegibility',
  };
}

const TextBody = memo(function TextBody({ el, hidden }: { el: TextElement; hidden?: boolean }) {
  const fontVersion = useFontVersion();
  useEnsureFonts([el.style]);
  const layout = useMemo(
    () => layoutText(el.text, el.style, el.rect.w),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [el.text, el.style, el.rect.w, fontVersion],
  );
  const css = textCss(el.style);
  return (
    <div
      className="pointer-events-none absolute"
      style={{ left: el.rect.x, top: el.rect.y, width: el.rect.w, height: el.rect.h, visibility: hidden ? 'hidden' : undefined }}
    >
      {layout.lines.map((line, i) => (
        <div
          key={i}
          className="absolute whitespace-pre"
          style={{ ...css, left: line.x, top: line.top, height: layout.lineHeight, lineHeight: `${layout.lineHeight}px` }}
        >
          {line.text}
        </div>
      ))}
    </div>
  );
});

export function MaskView({ el }: { el: TextElement }) {
  if (!el.mask?.enabled) return null;
  const r = el.mask.rect;
  return <div className="pointer-events-none absolute" style={{ left: r.x, top: r.y, width: r.w, height: r.h, background: el.mask.color }} />;
}

const StampBody = memo(function StampBody({ el }: { el: Extract<PageElement, { type: 'stamp' }> }) {
  const fontVersion = useFontVersion();
  useEnsureFonts([
    { fontFamily: 'inter', fontWeight: 700, italic: false },
    { fontFamily: 'inter', fontWeight: 500, italic: false },
  ]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const layout = useMemo(() => stampLayout(el), [el, fontVersion]);
  const line = (t: typeof layout.label) => (
    <div
      className="absolute whitespace-pre"
      style={{
        ...textCss(t.style),
        left: t.x,
        top: cssTopForBaseline({ ...t.style, lineHeight: 1 }, t.baseline),
        lineHeight: `${t.style.fontSize}px`,
        height: t.style.fontSize,
      }}
    >
      {t.text}
    </div>
  );
  return (
    <div
      className="pointer-events-none absolute"
      style={{
        left: el.rect.x,
        top: el.rect.y,
        width: el.rect.w,
        height: el.rect.h,
        border: `${layout.border}px solid ${el.color}`,
        borderRadius: layout.radius,
        background: `color-mix(in srgb, ${el.color} 7%, transparent)`,
        boxSizing: 'border-box',
      }}
    >
      <div className="absolute" style={{ left: -layout.border, top: -layout.border, width: el.rect.w, height: el.rect.h }}>
        {line(layout.label)}
        {layout.meta && line(layout.meta)}
      </div>
    </div>
  );
});

/** Tracés : largeur constante (contour) ou variable selon la pression du stylet (remplissage). */
const InkPaths = memo(function InkPaths({ el }: { el: Extract<PageElement, { type: 'ink' }> }) {
  const { stroke, fill } = useMemo(() => inkPaths(el.strokes, el.rect.w, el.rect.h, el.width), [el.strokes, el.rect.w, el.rect.h, el.width]);
  return (
    <>
      {stroke && <path d={stroke} fill="none" stroke={el.color} strokeWidth={el.width} strokeLinecap="round" strokeLinejoin="round" />}
      {fill && <path d={fill} fill={el.color} stroke="none" />}
    </>
  );
});

export const ElementView = memo(function ElementView({ el, hideText }: { el: PageElement; hideText?: boolean }) {
  const { rect } = el;
  switch (el.type) {
    case 'text':
      return <TextBody el={el} hidden={hideText} />;
    case 'markup':
      return (
        <>
          {el.parts.map((p, i) => {
            const r = denormalizeRect(p, rect);
            if (el.kind === 'highlight') {
              return (
                <div
                  key={i}
                  className="pointer-events-none absolute"
                  style={{ left: r.x, top: r.y, width: r.w, height: r.h, background: el.color, opacity: el.opacity, mixBlendMode: 'multiply' }}
                />
              );
            }
            const thickness = Math.max(0.8, r.h * 0.07);
            const top = el.kind === 'underline' ? r.y + r.h - thickness * 1.2 : r.y + r.h * 0.52 - thickness / 2;
            return (
              <div
                key={i}
                className="pointer-events-none absolute"
                style={{ left: r.x, top, width: r.w, height: thickness, background: el.color, opacity: el.opacity }}
              />
            );
          })}
        </>
      );
    case 'note':
      return (
        <div
          className="pointer-events-none absolute flex items-center justify-center rounded-[5px] shadow-[0_1px_3px_rgb(0_0_0/0.35)]"
          style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h, background: el.color, opacity: el.resolved ? 0.45 : 1 }}
        >
          <MessageSquareText style={{ width: rect.w * 0.62, height: rect.h * 0.62 }} className="text-white" strokeWidth={2.2} />
        </div>
      );
    case 'stamp':
      return <StampBody el={el} />;
    case 'ink':
      return (
        <svg
          className="pointer-events-none absolute overflow-visible"
          style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h, opacity: el.opacity }}
          viewBox={`0 0 ${rect.w} ${rect.h}`}
        >
          <InkPaths el={el} />
        </svg>
      );
    case 'image':
      return (
        <img
          alt=""
          draggable={false}
          src={el.dataUrl}
          className="pointer-events-none absolute select-none"
          style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h, opacity: el.opacity, objectFit: 'fill' }}
        />
      );
    case 'shape':
      return (
        <div
          className="pointer-events-none absolute"
          style={{
            left: rect.x,
            top: rect.y,
            width: rect.w,
            height: rect.h,
            background: el.fill,
            opacity: el.fillOpacity,
            outline: el.stroke ? `${el.strokeWidth}px solid ${el.stroke}` : undefined,
            outlineOffset: el.stroke ? -el.strokeWidth : undefined,
          }}
        />
      );
  }
});

/** Calque des éléments d'une page (masques d'abord, puis éléments dans l'ordre). */
export const ElementsLayer = memo(function ElementsLayer({
  elements,
  editingId,
  filter,
  erased,
}: {
  elements: PageElement[];
  editingId?: string | null;
  filter?: (el: PageElement) => boolean;
  /** Blocs dont les glyphes d'origine sont déjà retirés du rendu : pas de masque. */
  erased?: ReadonlySet<string>;
}) {
  const list = filter ? elements.filter(filter) : elements;
  return (
    <>
      {list.map((el) => (el.type === 'text' && !erased?.has(el.id) ? <MaskView key={`m-${el.id}`} el={el} /> : null))}
      {list.map((el) => (
        <ElementView key={el.id} el={el} hideText={el.id === editingId} />
      ))}
    </>
  );
});
