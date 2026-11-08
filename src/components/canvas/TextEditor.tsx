import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { styledSegments } from '@/engine/richText';
import { deleteElements, updateElement } from '@/state/commands';
import { useDocStore } from '@/state/documentStore';
import { noteRevision } from '@/state/revisions';
import { authorName } from '@/state/settingsStore';
import { setElementText } from '@/state/textOps';
import type { TextElement } from '@/state/types';
import { useUiStore } from '@/state/uiStore';
import { preciseScale, scaledTextCss } from './ElementView';

/** Lit le texte saisi (sauts de ligne compris) dans la zone éditable. */
function readText(div: HTMLElement): string {
  let text = div.innerText.replace(/\r\n?/g, '\n');
  // Un <br> final (ligne vide ajoutée par le navigateur) produit un \n de trop.
  if (text.endsWith('\n') && div.lastChild?.nodeName === 'BR') text = text.slice(0, -1);
  return text;
}

const visible = (r: DOMRect | undefined): r is DOMRect => !!r && (r.height > 0 || r.width > 0);

/** Boîte d'un caractère [offset, offset + 1) d'un nœud texte. */
function charRect(node: Text, offset: number): DOMRect | undefined {
  const r = document.createRange();
  r.setStart(node, offset);
  r.setEnd(node, offset + 1);
  return r.getClientRects()[0];
}

/** Ramène une position « élément + indice d'enfant » à une position dans un nœud texte. */
function textPosition(host: HTMLElement, node: Node, offset: number): [Node, number] {
  if (node.nodeType === Node.TEXT_NODE) return [node, offset];
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  const before = offset > 0 ? node.childNodes[offset - 1] : null;
  if (before) {
    // Fin du dernier texte qui précède la position.
    let last: Text | null = null;
    let t: Text | null;
    while ((t = walker.nextNode() as Text | null)) {
      if (before === t || before.contains(t) || before.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_PRECEDING) last = t;
    }
    if (last) return [last, last.data.length];
  }
  const after = node.childNodes[offset] ?? null;
  let t: Text | null;
  walker.currentNode = host;
  while ((t = walker.nextNode() as Text | null)) if (!after || after === t || after.contains(t) || after.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING) return [t, 0];
  return [node, offset];
}

/**
 * Position écran du curseur (bord gauche, haut, hauteur). Le navigateur ne
 * donne aucune boîte juste après un saut de ligne : on se rabat alors sur le
 * caractère suivant, le nœud texte suivant ou le <br> final.
 */
function caretClientRect(host: HTMLElement, at: Node, at0: number): { x: number; y: number; h: number } | null {
  const [node, offset] = textPosition(host, at, at0);
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const direct = range.getClientRects()[0] ?? range.getBoundingClientRect();
  if (visible(direct)) return { x: direct.left, y: direct.top, h: direct.height };
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node as Text;
    if (offset < text.data.length) {
      const r = charRect(text, offset);
      if (visible(r)) return { x: r.left, y: r.top, h: r.height };
    }
    // Premier caractère du nœud texte suivant (ligne commençant après un \n).
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    walker.currentNode = text;
    let next = walker.nextNode() as Text | null;
    while (next && !next.data.length) next = walker.nextNode() as Text | null;
    if (next) {
      const r = charRect(next, 0);
      if (visible(r)) return { x: r.left, y: r.top, h: r.height };
    }
  }
  const br = host.lastChild?.nodeName === 'BR' ? (host.lastChild as HTMLElement).getBoundingClientRect() : undefined;
  if (visible(br)) return { x: br.left, y: br.top, h: br.height };
  return null;
}

interface Caret {
  x: number;
  y: number;
  h: number;
  w: number;
  key: string;
}

/**
 * Édition en place d'un bloc de texte, à l'identique de l'original : chaque
 * segment garde sa couleur, sa graisse, son italique, sa police et son corps,
 * et chaque ligne reste une ligne.
 *
 * Le contenu affiché est figé à l'ouverture puis laissé au navigateur
 * (contenteditable) : un caractère saisi prend le style du segment où se
 * trouve le curseur ; le texte lu après chaque saisie met à jour le modèle,
 * dont les segments sont recalés de la même façon (voir `remapRuns`).
 *
 * Fidélité : le texte est composé à un corps agrandi puis réduit (comme le
 * rendu final), sans quoi l'arrondi au pixel des jambages décalerait les
 * lignes d'un texte de 5 ou 6 pt. Le curseur natif, réduit d'autant, serait
 * invisible : il est remplacé par un curseur dessiné à l'échelle de l'écran.
 */
export function TextEditor({ el }: { el: TextElement }) {
  const ref = useRef<HTMLDivElement>(null);
  const lastText = useRef(el.text);
  const [initial] = useState(() => styledSegments(el.text, el.style, el.runs));
  const zoom = useUiStore((s) => s.zoom);

  // La boîte de ligne vide (texte vide) prend le corps le plus petit utilisé :
  // il ne doit jamais agrandir une ligne par rapport au rendu final.
  const minSize = Math.min(el.style.fontSize, ...initial.map((s) => s.style.fontSize));
  const [k] = useState(() => preciseScale(minSize));
  const customCaret = k > 1;
  const [caret, setCaret] = useState<Caret | null>(null);

  const updateCaret = useCallback(() => {
    const div = ref.current;
    if (!div || !customCaret) return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed || !sel.anchorNode || !div.contains(sel.anchorNode) || document.activeElement !== div) {
      setCaret(null);
      return;
    }
    const host = div.getBoundingClientRect();
    // Pixels écran par unité de page (zoom et réduction compris).
    const scale = host.width / el.rect.w;
    if (!(scale > 0)) return;
    const pos = caretClientRect(div, sel.anchorNode, sel.anchorOffset) ?? {
      x: host.left + (el.style.align === 'center' ? host.width / 2 : el.style.align === 'right' ? host.width : 0),
      y: host.top,
      h: minSize * 1.15 * scale,
    };
    const x = el.rect.x + (pos.x - host.left) / scale;
    const y = el.rect.y + (pos.y - host.top) / scale;
    setCaret({ x, y, h: pos.h / scale, w: 1.5 / scale, key: `${x.toFixed(2)}:${y.toFixed(2)}` });
  }, [customCaret, el.rect.x, el.rect.y, el.rect.w, el.style.align, minSize]);

  useEffect(() => {
    // Différé d'une frame : si l'éditeur naît pendant un pointerdown, le
    // mousedown natif qui suit déplacerait le focus et fermerait l'édition.
    const frame = requestAnimationFrame(() => {
      const div = ref.current;
      if (!div) return;
      div.focus({ preventScroll: true });
      // Curseur en fin de texte, dans le dernier segment (la saisie en prend le style).
      const [node, offset] = textPosition(div, div, div.childNodes.length);
      window.getSelection()?.collapse(node, offset);
      updateCaret();
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [el.id]);

  useEffect(() => {
    if (!customCaret) return;
    document.addEventListener('selectionchange', updateCaret);
    window.addEventListener('resize', updateCaret);
    void document.fonts?.ready.then(updateCaret);
    return () => {
      document.removeEventListener('selectionchange', updateCaret);
      window.removeEventListener('resize', updateCaret);
    };
  }, [customCaret, updateCaret]);

  // Zoom ou boîte modifiés : le curseur est replacé.
  useLayoutEffect(updateCaret, [updateCaret, zoom]);

  const commit = () => {
    const div = ref.current;
    if (!div) return;
    const text = readText(div);
    if (text === lastText.current) return;
    lastText.current = text;
    updateElement<TextElement>(
      el.id,
      (d) => {
        setElementText(d, text);
        noteRevision(d, 'human', { author: authorName() });
      },
      'Saisie de texte',
      `type:${el.id}`,
    );
  };

  const finish = () => {
    const current = useDocStore.getState().history?.present.pages.flatMap((p) => p.elements).find((e) => e.id === el.id);
    useUiStore.getState().setEditingText(null);
    useDocStore.getState().seal();
    if (current && current.type === 'text' && !current.text.trim() && !current.origin) deleteElements([el.id]);
  };

  return (
    <>
      <div
        ref={ref}
        data-page-ignore
        contentEditable="plaintext-only"
        suppressContentEditableWarning
        spellCheck
        lang="fr"
        role="textbox"
        aria-multiline="true"
        aria-label="Texte du bloc"
        onInput={() => {
          commit();
          updateCaret();
        }}
        onBlur={() => {
          setCaret(null);
          commit();
          finish();
        }}
        onPaste={(e) => {
          // Collage en texte brut (même hors « plaintext-only »).
          e.preventDefault();
          const text = e.clipboardData.getData('text/plain');
          document.execCommand('insertText', false, text);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
            e.preventDefault();
            ref.current?.blur();
          }
        }}
        onPointerDown={(e) => e.stopPropagation()}
        className="absolute m-0 border-0 bg-transparent p-0 outline-none"
        style={{
          ...scaledTextCss(el.style, k),
          fontSize: minSize * k,
          // Interlignage relatif : chaque segment l'applique à son propre corps,
          // comme la mise en page de l'aperçu et de l'export.
          lineHeight: el.style.lineHeight,
          left: el.rect.x,
          top: el.rect.y,
          width: el.rect.w * k,
          minHeight: el.style.fontSize * el.style.lineHeight * k,
          transform: k === 1 ? undefined : `scale(${1 / k})`,
          transformOrigin: '0 0',
          textAlign: el.style.align,
          whiteSpace: 'pre-wrap',
          overflowWrap: 'break-word',
          caretColor: customCaret ? 'transparent' : '#6366F1',
          boxShadow: `0 0 0 ${0.75 * k}px rgb(99 102 241 / 0.9), 0 0 0 ${3 * k}px rgb(99 102 241 / 0.15)`,
          borderRadius: k,
          cursor: 'text',
        }}
      >
        {initial.map((seg, i) =>
          seg.text ? (
            <span key={i} style={{ ...scaledTextCss(seg.style, k), lineHeight: el.style.lineHeight }}>
              {seg.text}
            </span>
          ) : null,
        )}
      </div>
      {caret && (
        <div
          key={caret.key}
          aria-hidden
          data-page-ignore
          className="mz-caret pointer-events-none absolute"
          style={{ left: caret.x - caret.w / 2, top: caret.y, width: caret.w, height: caret.h, background: '#6366F1' }}
        />
      )}
    </>
  );
}
