/**
 * Presse-papiers : texte riche de l'éditeur (segments de style conservés
 * d'un bloc à l'autre) et éléments de page (Ctrl+C / Ctrl+X / Ctrl+V).
 *
 * Trois représentations sont écrites à chaque copie :
 *  - un type MIME propre (`application/x-milooze+json`) lu par Milooze PDF ;
 *  - du HTML stylé (gras, italique, couleur, corps, police) pour Word, Google
 *    Docs ou un courriel, qui porte aussi le JSON dans un attribut `data-` au
 *    cas où le type propre ne survit pas au presse-papiers du système ;
 *  - du texte brut.
 */
import type { PageElement, TextRun, TextStyle } from '@/state/types';
import { getFamily } from './fonts';
import { ATTR_KEYS, fromPerChar, normalizeRuns, styledSegments, type RunAttrs } from './richText';

export const MILOOZE_MIME = 'application/x-milooze+json';
const CLIP_VERSION = 1;

export interface TextClip {
  kind: 'text';
  text: string;
  /** Style de base auquel les segments sont relatifs. */
  base: TextStyle;
  runs?: TextRun[];
}

export interface ElementsClip {
  kind: 'elements';
  elements: PageElement[];
}

export type Clip = TextClip | ElementsClip;

/* ------------------------------------------------------------------ */
/* Écriture                                                            */
/* ------------------------------------------------------------------ */

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const fmt = (n: number) => String(Math.round(n * 100) / 100);

/** Spans stylés d'un texte riche (sauts de ligne en `<br>`). */
export function richToHtml(text: string, base: TextStyle, runs?: TextRun[] | null): string {
  return styledSegments(text, base, runs)
    .map((seg) => {
      const st = seg.style;
      const fam = getFamily(st.fontFamily);
      const css = [
        `font-family:'${fam.label.replace(/'/g, '')}',${fam.category === 'serif' ? 'serif' : fam.category === 'mono' ? 'monospace' : 'sans-serif'}`,
        `font-size:${fmt(st.fontSize)}pt`,
        `font-weight:${st.fontWeight}`,
        `font-style:${st.italic ? 'italic' : 'normal'}`,
        `color:${st.color}`,
      ];
      if (st.letterSpacing) css.push(`letter-spacing:${fmt(st.letterSpacing)}pt`);
      if (seg.attrs.rise) css.push(`vertical-align:${fmt(seg.attrs.rise * base.fontSize)}pt`);
      const body = escapeHtml(seg.text).split('\n').join('<br>');
      return `<span style="${css.join(';')}">${body}</span>`;
    })
    .join('');
}

function payloadAttr(clip: Clip): string {
  return encodeURIComponent(JSON.stringify({ v: CLIP_VERSION, ...clip }));
}

/** HTML complet d'un presse-papiers (JSON porté par `data-milooze`). */
export function clipToHtml(clip: Clip): string {
  if (clip.kind === 'text') return `<div data-milooze="${payloadAttr(clip)}">${richToHtml(clip.text, clip.base, clip.runs)}</div>`;
  const parts = clip.elements.map((el) => {
    if (el.type === 'text') return `<p>${richToHtml(el.text, el.style, el.runs)}</p>`;
    if (el.type === 'note' || el.type === 'stamp') return `<p>${escapeHtml(el.type === 'note' ? el.text : el.label)}</p>`;
    return '';
  });
  return `<div data-milooze="${payloadAttr(clip)}">${parts.join('')}</div>`;
}

export function clipToText(clip: Clip): string {
  if (clip.kind === 'text') return clip.text;
  return clip.elements
    .map((el) => (el.type === 'text' ? el.text : el.type === 'note' ? el.text : el.type === 'stamp' ? el.label : ''))
    .filter(Boolean)
    .join('\n\n');
}

/** Écrit le presse-papiers d'un événement copy / cut. */
export function writeClip(dt: DataTransfer, clip: Clip): void {
  try {
    dt.setData(MILOOZE_MIME, JSON.stringify({ v: CLIP_VERSION, ...clip }));
  } catch {
    /* type non accepté */
  }
  dt.setData('text/html', clipToHtml(clip));
  dt.setData('text/plain', clipToText(clip));
}

/** Écrit le presse-papiers système hors événement (raccourci clavier, bouton). */
export async function writeClipAsync(clip: Clip): Promise<boolean> {
  const text = clipToText(clip);
  const html = clipToHtml(clip);
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([text], { type: 'text/plain' }), 'text/html': new Blob([html], { type: 'text/html' }) })]);
      return true;
    }
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* refusé par le navigateur */
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Lecture                                                             */
/* ------------------------------------------------------------------ */

function parsePayload(json: string): Clip | null {
  try {
    const obj = JSON.parse(json) as { v?: number; kind?: string } & Record<string, unknown>;
    if (!obj || typeof obj !== 'object') return null;
    if (obj.kind === 'text' && typeof obj.text === 'string' && obj.base && typeof obj.base === 'object') {
      return { kind: 'text', text: obj.text, base: obj.base as TextStyle, runs: Array.isArray(obj.runs) ? (obj.runs as TextRun[]) : undefined };
    }
    if (obj.kind === 'elements' && Array.isArray(obj.elements)) return { kind: 'elements', elements: obj.elements as PageElement[] };
  } catch {
    /* pas un presse-papiers Milooze */
  }
  return null;
}

/** Presse-papiers Milooze contenu dans un HTML (attribut `data-milooze`). */
export function clipFromHtml(html: string): Clip | null {
  const m = /data-milooze="([^"]+)"/.exec(html);
  if (!m) return null;
  try {
    return parsePayload(decodeURIComponent(m[1]));
  } catch {
    return null;
  }
}

export interface ReadClip {
  clip: Clip | null;
  text: string;
  html: string;
}

/** Lit un presse-papiers d'événement paste : contenu Milooze, HTML et texte brut. */
export function readClip(dt: DataTransfer | null): ReadClip {
  if (!dt) return { clip: null, text: '', html: '' };
  let clip: Clip | null = null;
  try {
    const own = dt.getData(MILOOZE_MIME);
    if (own) clip = parsePayload(own);
  } catch {
    /* type non lisible */
  }
  const html = dt.getData('text/html') ?? '';
  if (!clip && html) clip = clipFromHtml(html);
  const text = (dt.getData('text/plain') ?? '').replace(/\r\n?/g, '\n');
  return { clip, text, html };
}

/* ------------------------------------------------------------------ */
/* HTML externe → texte riche                                          */
/* ------------------------------------------------------------------ */

function hexColor(value: string): string | null {
  const v = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(v);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join('') : hex[1];
    return `#${h.toUpperCase()}`;
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(v);
  if (rgb) {
    const to = (n: string) => Math.min(255, Number(n)).toString(16).padStart(2, '0').toUpperCase();
    return `#${to(rgb[1])}${to(rgb[2])}${to(rgb[3])}`;
  }
  const named: Record<string, string> = { black: '#000000', white: '#FFFFFF', red: '#FF0000', blue: '#0000FF', green: '#008000', gray: '#808080', grey: '#808080' };
  return named[v] ?? null;
}

function sizePt(value: string): number | null {
  const m = /^([\d.]+)\s*(pt|px|em|rem|%)?$/.exec(value.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  switch (m[2]) {
    case 'px':
      return n * 0.75;
    case 'pt':
    case undefined:
      return n;
    default:
      return null;
  }
}

interface InlineState {
  bold: boolean;
  italic: boolean;
  color: string | null;
  size: number | null;
  rise: number;
}

const BLOCKS = new Set(['P', 'DIV', 'LI', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'TABLE', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'UL', 'OL']);

/**
 * Texte riche depuis du HTML venant d'une autre application (Word, Docs,
 * navigateur) : gras, italique, couleur, corps, exposants et sauts de
 * paragraphe, exprimés par rapport au style de base de la destination.
 * Null hors navigateur (pas de DOMParser).
 */
export function richFromHtml(html: string, base: TextStyle): { text: string; runs?: TextRun[] } | null {
  if (typeof DOMParser === 'undefined') return null;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const chars: { ch: string; attrs: RunAttrs }[] = [];
  const attrsOf = (st: InlineState): RunAttrs => {
    const out: RunAttrs = {};
    if (st.bold && base.fontWeight < 600) out.fontWeight = 700;
    if (!st.bold && base.fontWeight >= 600) out.fontWeight = 400;
    if (st.italic !== base.italic) out.italic = st.italic;
    if (st.color && st.color !== base.color) out.color = st.color;
    if (st.size && Math.abs(st.size / base.fontSize - 1) >= 0.005) out.fontScale = Math.round((st.size / base.fontSize) * 1000) / 1000;
    if (st.rise) out.rise = st.rise;
    return out;
  };
  const push = (ch: string, st: InlineState) => chars.push({ ch, attrs: attrsOf(st) });
  const endsLine = () => !chars.length || chars[chars.length - 1].ch === '\n';
  const walk = (node: Node, st: InlineState) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const raw = (node as Text).data.replace(/[\r\n\t]+/g, ' ');
      for (const ch of raw) {
        if (ch === ' ' && (endsLine() || chars[chars.length - 1].ch === ' ')) continue;
        push(ch, st);
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    const tag = el.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'META' || tag === 'HEAD') return;
    if (tag === 'BR') {
      push('\n', st);
      return;
    }
    const next: InlineState = { ...st };
    if (tag === 'B' || tag === 'STRONG') next.bold = true;
    if (tag === 'I' || tag === 'EM') next.italic = true;
    if (tag === 'SUP') {
      next.rise = 0.33;
      next.size = (st.size ?? base.fontSize) * 0.65;
    }
    if (tag === 'SUB') {
      next.rise = -0.15;
      next.size = (st.size ?? base.fontSize) * 0.65;
    }
    const style = el.getAttribute('style') ?? '';
    for (const decl of style.split(';')) {
      const [k, ...rest] = decl.split(':');
      const value = rest.join(':').trim();
      if (!k || !value) continue;
      switch (k.trim().toLowerCase()) {
        case 'font-weight':
          next.bold = value === 'bold' || value === 'bolder' || Number(value) >= 600;
          break;
        case 'font-style':
          next.italic = value === 'italic' || value === 'oblique';
          break;
        case 'color': {
          const c = hexColor(value);
          if (c) next.color = c;
          break;
        }
        case 'font-size': {
          const s = sizePt(value);
          if (s) next.size = s;
          break;
        }
        default:
          break;
      }
    }
    const block = BLOCKS.has(tag);
    if (block && !endsLine()) push('\n', st);
    el.childNodes.forEach((c) => walk(c, next));
    if (block && !endsLine()) push('\n', st);
  };
  walk(doc.body, { bold: false, italic: false, color: null, size: null, rise: 0 });
  // Blancs de fin de ligne et lignes vides de bord retirés.
  while (chars.length && (chars[chars.length - 1].ch === '\n' || chars[chars.length - 1].ch === ' ')) chars.pop();
  while (chars.length && chars[0].ch === '\n') chars.shift();
  for (let i = chars.length - 1; i > 0; i--) if (chars[i].ch === '\n' && chars[i - 1].ch === ' ') chars.splice(i - 1, 1);
  if (!chars.length) return null;
  const text = chars.map((c) => c.ch).join('');
  const runs = normalizeRuns(fromPerChar(chars.map((c) => c.attrs)));
  return { text, runs };
}

/** Les segments d'un presse-papiers riche comportent-ils des attributs connus ? */
export function hasStyledRuns(runs?: TextRun[] | null): boolean {
  return !!runs?.some((r) => ATTR_KEYS.some((k) => r[k] !== undefined));
}
