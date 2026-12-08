/**
 * Copier, couper et coller des éléments de page (hors édition de texte) :
 * éléments sélectionnés, texte riche venant de l'éditeur, texte ou HTML
 * d'une autre application, images.
 */
import { clipFromHtml, readClip, richFromHtml, writeClip, writeClipAsync, type Clip } from '@/engine/clipboard';
import { clampRectToBounds } from '@/engine/geometry';
import { canvasMeasurer, layoutText } from '@/engine/textLayout';
import { apply, findElement, findPage } from './commands';
import { getDoc } from './documentStore';
import { cloneElement, createImage, createText } from './factories';
import { authorName } from './settingsStore';
import { setElementRich } from './textOps';
import type { PageElement, TextElement, TextStyle } from './types';
import { useUiStore } from './uiStore';

/** Dernier presse-papiers écrit par l'application (repli quand le système ne le restitue pas). */
let internal: Clip | null = null;

function selectedElements(): { pageId: string; element: PageElement }[] {
  const doc = getDoc();
  if (!doc) return [];
  const ids = useUiStore.getState().selectedElementIds;
  return ids.map((id) => findElement(doc, id)).filter((f): f is NonNullable<typeof f> => !!f).map((f) => ({ pageId: f.page.id, element: f.element }));
}

/** Presse-papiers des éléments sélectionnés (null si rien n'est sélectionné). */
export function selectionClip(): Clip | null {
  const found = selectedElements();
  if (!found.length) return null;
  return { kind: 'elements', elements: found.map((f) => structuredClone(f.element)) };
}

/** Copie la sélection : dans l'événement copy si fourni, sinon dans le presse-papiers système. */
export function copySelection(dt?: DataTransfer | null): boolean {
  const clip = selectionClip();
  if (!clip) return false;
  internal = clip;
  if (dt) writeClip(dt, clip);
  else void writeClipAsync(clip);
  return true;
}

export function cutSelection(dt?: DataTransfer | null): boolean {
  if (!copySelection(dt)) return false;
  const ids = useUiStore.getState().selectedElementIds;
  const set = new Set(ids);
  const ok = apply(ids.length > 1 ? `Couper ${ids.length} éléments` : 'Couper', (d) => {
    for (const page of d.pages) page.elements = page.elements.filter((e) => !set.has(e.id));
  });
  if (ok) useUiStore.getState().selectElements([]);
  return ok;
}

/** Copie un texte arbitraire (bloc du PDF survolé) avec son corps. */
export function copyText(text: string, style: TextStyle, dt?: DataTransfer | null): void {
  const clip: Clip = { kind: 'text', text, base: style };
  internal = clip;
  if (dt) writeClip(dt, clip);
  else void writeClipAsync(clip);
}

function targetPage() {
  const doc = getDoc();
  if (!doc) return null;
  const ui = useUiStore.getState();
  return doc.pages.find((p: { id: string }) => p.id === ui.activePageId) ?? doc.pages[0] ?? null;
}

function insertElements(pageId: string, elements: PageElement[], label: string): string[] {
  const ok = apply(label, (d) => {
    const page = findPage(d, pageId);
    if (page) for (const el of elements) page.elements.push(el as never);
  });
  if (!ok) return [];
  const ids = elements.map((e) => e.id);
  useUiStore.getState().selectElements(ids, pageId);
  return ids;
}

/** Nouveau bloc de texte au centre de la page, dimensionné sur son contenu. */
function textElementFor(page: { id: string; width: number; height: number }, text: string, base: TextStyle, runs?: TextElement['runs']): TextElement {
  const style: TextStyle = { ...base, align: base.align ?? 'left' };
  const natural = layoutText(text, style, 1e6, canvasMeasurer, runs);
  const w = Math.min(page.width * 0.8, Math.max(40, natural.contentWidth * 1.02 + 2));
  const el = createText({ x: (page.width - w) / 2, y: page.height * 0.42, w, h: style.fontSize * style.lineHeight }, authorName(), '', style);
  setElementRich(el, text, runs);
  el.rect = clampRectToBounds(el.rect, page.width, page.height);
  return el;
}

const PASTE_OFFSET = 12;

/** Colle un presse-papiers Milooze (éléments ou texte riche). Renvoie les identifiants créés. */
export function pasteClipObject(clip: Clip): string[] {
  const page = targetPage();
  if (!page) return [];
  if (clip.kind === 'elements') {
    const copies = clip.elements.map((el) => {
      const copy = cloneElement(el, PASTE_OFFSET, PASTE_OFFSET);
      if (copy.type === 'text') {
        // Un bloc collé est un nouveau texte : il ne remplace rien sur la page.
        copy.mask = null;
        copy.origin = null;
        copy.erase = undefined;
      }
      copy.author = authorName();
      copy.rect = clampRectToBounds(copy.rect, page.width, page.height);
      return copy;
    });
    return insertElements(page.id, copies, copies.length > 1 ? `Coller ${copies.length} éléments` : 'Coller');
  }
  if (!clip.text.trim()) return [];
  return insertElements(page.id, [textElementFor(page, clip.text, clip.base, clip.runs)], 'Coller le texte');
}

/** Image collée depuis le presse-papiers (capture d'écran, fichier image). */
async function pasteImage(file: File): Promise<string[]> {
  const page = targetPage();
  if (!page) return [];
  const mime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  const dims = await new Promise<{ width: number; height: number }>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error('image illisible'));
    img.src = dataUrl;
  });
  const maxW = page.width * 0.6;
  const scale = Math.min(1, maxW / Math.max(1, dims.width * 0.75));
  const w = dims.width * 0.75 * scale;
  const h = dims.height * 0.75 * scale;
  const el = createImage({ x: (page.width - w) / 2, y: (page.height - h) / 2, w, h }, authorName(), { dataUrl, mime, width: dims.width, height: dims.height });
  return insertElements(page.id, [el], 'Coller une image');
}

/**
 * Colle le contenu d'un événement paste hors édition : éléments Milooze,
 * texte riche de l'éditeur, image, HTML ou texte d'une autre application.
 * Renvoie vrai si quelque chose a été collé (ou est en cours de collage).
 */
export function pasteFromEvent(dt: DataTransfer | null): boolean {
  const page = targetPage();
  if (!page) return false;
  const image = dt ? [...dt.files].find((f) => f.type.startsWith('image/')) : undefined;
  if (image) {
    void pasteImage(image);
    return true;
  }
  const { clip, text, html } = readClip(dt);
  const own = clip ?? (html ? clipFromHtml(html) : null);
  if (own) return pasteClipObject(own).length > 0;
  const base: TextStyle = { fontFamily: 'inter', fontWeight: 400, italic: false, fontSize: 11, lineHeight: 1.3, letterSpacing: 0, color: '#111827', align: 'left' };
  if (html) {
    const rich = richFromHtml(html, base);
    if (rich && rich.text.trim()) return pasteClipObject({ kind: 'text', text: rich.text, base, runs: rich.runs }).length > 0;
  }
  if (text.trim()) return pasteClipObject({ kind: 'text', text: text.trim(), base }).length > 0;
  if (internal) return pasteClipObject(internal).length > 0;
  return false;
}

/** Collage sans événement (bouton, menu) : presse-papiers système puis interne. */
export async function pasteFromSystem(): Promise<boolean> {
  try {
    if (navigator.clipboard?.read) {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        if (item.types.includes('text/html')) {
          const html = await (await item.getType('text/html')).text();
          const own = clipFromHtml(html);
          if (own) return pasteClipObject(own).length > 0;
        }
      }
    }
    if (navigator.clipboard?.readText) {
      const text = await navigator.clipboard.readText();
      if (text.trim()) {
        const base: TextStyle = { fontFamily: 'inter', fontWeight: 400, italic: false, fontSize: 11, lineHeight: 1.3, letterSpacing: 0, color: '#111827', align: 'left' };
        return pasteClipObject({ kind: 'text', text: text.trim(), base }).length > 0;
      }
    }
  } catch {
    /* lecture refusée */
  }
  if (internal) return pasteClipObject(internal).length > 0;
  return false;
}
