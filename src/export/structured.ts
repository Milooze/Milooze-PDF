/**
 * Extraction structurée (Markdown / JSON) de la version raffinée : texte
 * visible (original non masqué + corrections), titres déduits du corps,
 * listes, et annotations de relecture.
 */
import { elementName } from '@/state/commands';
import { groupBlocks, groupLines, extractPageText, type TextBlock } from '@/engine/text';
import { visibleFragments } from '@/diff/model';
import type { DocumentModel, Rect, SourceDoc, TextElement } from '@/state/types';

export type BlockType = 'heading' | 'paragraph' | 'list-item';

export interface StructuredBlock {
  type: BlockType;
  level?: 1 | 2 | 3;
  text: string;
  bbox: Rect;
  fontSize: number;
}

export interface StructuredAnnotation {
  type: string;
  text?: string;
  author: string;
  resolved?: boolean;
  bbox: Rect;
}

/** Couche delta : un bloc corrigé, son texte d'origine et ses versions. */
export interface StructuredEdit {
  id: string;
  bbox: Rect;
  /** Texte d'origine du PDF (null pour un texte ajouté). */
  original: string | null;
  text: string;
  /** Provenance de la dernière modification. */
  source: 'human' | 'ai' | 'unchanged';
  model?: string;
  erase: 'native' | 'cover' | null;
  revisions: { source: 'original' | 'human' | 'ai'; author: string; at: string; model?: string; instruction?: string; text: string }[];
}

export interface StructuredPage {
  number: number;
  width: number;
  height: number;
  rotation: number;
  status: string;
  label: string | null;
  blocks: StructuredBlock[];
  annotations: StructuredAnnotation[];
  /** Blocs de texte corrigés ou ajoutés (export JSON). */
  edits?: StructuredEdit[];
}

export interface StructuredDocument {
  meta: {
    title: string;
    author: string;
    subject: string;
    keywords: string;
    pages: number;
    source: string | null;
    generator: string | null;
    exportedAt: string;
    tool: string;
  };
  pages: StructuredPage[];
}

const BULLET = /^\s*([•◦▪▫●○■□‣⁃–—\-*·]|\d{1,3}[.)]|[a-z][.)])\s+/u;

const round = (r: Rect): Rect => ({
  x: Math.round(r.x * 10) / 10,
  y: Math.round(r.y * 10) / 10,
  w: Math.round(r.w * 10) / 10,
  h: Math.round(r.h * 10) / 10,
});

function readingOrder(blocks: TextBlock[]): TextBlock[] {
  return [...blocks].sort((a, b) => (Math.abs(a.rect.y - b.rect.y) < 4 ? a.rect.x - b.rect.x : a.rect.y - b.rect.y));
}

export async function extractStructure(doc: DocumentModel, primary: SourceDoc | null): Promise<StructuredDocument> {
  const perPage: TextBlock[][] = [];
  for (const page of doc.pages) {
    const text = page.source ? await extractPageText(page.source.sourceId, page.source.index).catch(() => null) : null;
    const frags = visibleFragments(page, text);
    perPage.push(readingOrder(groupBlocks(groupLines(frags), frags)));
  }
  // Corps de texte de référence : taille la plus représentée (pondérée par le nombre de caractères).
  const weights = new Map<number, number>();
  for (const blocks of perPage) for (const b of blocks) {
    const key = Math.round(b.size * 2) / 2;
    weights.set(key, (weights.get(key) ?? 0) + b.text.length);
  }
  const body = [...weights.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 11;

  const pages: StructuredPage[] = doc.pages.map((page, i) => {
    const blocks: StructuredBlock[] = perPage[i].map((b) => {
      const ratio = b.size / body;
      const short = b.text.length < 140;
      if (short && ratio >= 1.6) return { type: 'heading', level: 1, text: b.text, bbox: round(b.rect), fontSize: b.size };
      if (short && ratio >= 1.22) return { type: 'heading', level: 2, text: b.text, bbox: round(b.rect), fontSize: b.size };
      if (short && ratio >= 1.08 && b.lines.length === 1) return { type: 'heading', level: 3, text: b.text, bbox: round(b.rect), fontSize: b.size };
      if (BULLET.test(b.text)) return { type: 'list-item', text: b.text.replace(BULLET, (m) => (/\d|[a-z][.)]/.test(m) ? m.trimStart() : '')), bbox: round(b.rect), fontSize: b.size };
      return { type: 'paragraph', text: b.text, bbox: round(b.rect), fontSize: b.size };
    });
    const annotations: StructuredAnnotation[] = page.elements
      .filter((e) => e.type !== 'text' && e.type !== 'shape' && e.type !== 'image')
      .map((e) => ({
        type: elementName(e),
        text: e.type === 'note' ? e.text : e.type === 'stamp' ? e.label : undefined,
        author: e.author,
        resolved: e.type === 'note' ? e.resolved : undefined,
        bbox: round(e.rect),
      }));
    const edits: StructuredEdit[] = page.elements
      .filter((e): e is TextElement => e.type === 'text')
      .map((e) => ({
        id: e.id,
        bbox: round(e.rect),
        original: e.origin?.originalText ?? null,
        text: e.text,
        source: e.provenance?.source ?? (e.origin && e.origin.originalText === e.text ? 'unchanged' : 'human'),
        ...(e.provenance?.model ? { model: e.provenance.model } : {}),
        erase: e.origin && e.mask?.enabled ? (e.erase ?? 'native') : null,
        revisions: (e.revisions ?? []).map((r) => ({
          source: r.source,
          author: r.author,
          at: new Date(r.at).toISOString(),
          ...(r.model ? { model: r.model } : {}),
          ...(r.instruction ? { instruction: r.instruction } : {}),
          text: r.text,
        })),
      }));
    return {
      number: i + 1,
      width: Math.round(page.width * 100) / 100,
      height: Math.round(page.height * 100) / 100,
      rotation: page.rotation,
      status: page.status,
      label: page.label,
      blocks,
      annotations,
      edits,
    };
  });
  return {
    meta: {
      title: doc.title,
      author: doc.metadata.author,
      subject: doc.metadata.subject,
      keywords: doc.metadata.keywords,
      pages: doc.pages.length,
      source: primary?.name ?? null,
      generator: primary?.info.generator ?? null,
      exportedAt: new Date().toISOString(),
      tool: 'Milooze PDF',
    },
    pages,
  };
}

function mdEscape(text: string): string {
  return text.replace(/([\\`*_[\]#<>])/g, '\\$1');
}

export function toMarkdown(s: StructuredDocument): string {
  const out: string[] = [];
  out.push('---');
  out.push(`title: ${JSON.stringify(s.meta.title)}`);
  if (s.meta.author) out.push(`author: ${JSON.stringify(s.meta.author)}`);
  if (s.meta.subject) out.push(`subject: ${JSON.stringify(s.meta.subject)}`);
  out.push(`pages: ${s.meta.pages}`);
  out.push(`exported: ${s.meta.exportedAt}`);
  out.push('---', '');
  let firstHeadingIsTitle = false;
  for (const page of s.pages) {
    out.push(`<!-- Page ${page.number}${page.label ? ` · ${page.label}` : ''} -->`, '');
    let inList = false;
    for (const b of page.blocks) {
      if (b.type !== 'list-item' && inList) {
        out.push('');
        inList = false;
      }
      if (b.type === 'heading') {
        const level = b.level === 1 && firstHeadingIsTitle ? 2 : (b.level ?? 2);
        if (b.level === 1) firstHeadingIsTitle = true;
        out.push(`${'#'.repeat(level)} ${mdEscape(b.text)}`, '');
      } else if (b.type === 'list-item') {
        out.push(/^\d|^[a-z][.)]/.test(b.text) ? mdEscape(b.text) : `- ${mdEscape(b.text)}`);
        inList = true;
      } else {
        out.push(mdEscape(b.text), '');
      }
    }
    if (inList) out.push('');
    const notes = page.annotations.filter((a) => a.type === 'note' && a.text?.trim());
    for (const n of notes) {
      out.push(`> **Note de révision** (${n.author}${n.resolved ? ', résolue' : ''}) : ${n.text!.trim().replace(/\n+/g, ' ')}`, '');
    }
    if (page.number < s.pages.length) out.push('---', '');
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}
