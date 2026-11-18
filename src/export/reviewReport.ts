/**
 * Rapport de relecture : ce qui a été fait sur le document, page par page —
 * statut, textes modifiés (avant / après, par qui, à la main ou par Claude),
 * notes, tampons, annotations — en classeur Excel ou en PDF mis en page.
 */
import { PDFDocument, rgb, type PDFPage } from 'pdf-lib';
import { changeExcerpt, type ExcerptPart } from '@/lib/changeExcerpt';
import { buildXlsx } from '@/lib/xlsx';
import { isModified } from '@/state/revisions';
import type { DocumentModel, PageStatus, TextElement } from '@/state/types';
import type { FontSpec, PdfTextWriter as Writer } from './fontWriter';

export interface ReviewChange {
  page: number;
  kind: 'modified' | 'added' | 'deleted';
  before: string;
  after: string;
  source: 'human' | 'ai';
  author: string;
  model?: string;
  instruction?: string;
  at: number | null;
}

export interface ReviewData {
  title: string;
  fileName: string;
  generatedAt: number;
  reviewer: string;
  pages: { number: number; status: PageStatus; changes: number; ai: number; notes: number; openNotes: number; stamps: number; annotations: number }[];
  changes: ReviewChange[];
  notes: { page: number; text: string; author: string; at: number; resolved: boolean }[];
  stamps: { page: number; label: string; author: string; date: string }[];
}

export const STATUS_LABELS: Record<PageStatus, string> = { draft: 'Brouillon', review: 'À revoir', approved: 'Validée' };

function lastRevision(el: TextElement) {
  const r = el.revisions?.length ? el.revisions[el.revisions.length - 1] : null;
  return r && r.source !== 'original' ? r : null;
}

/** Données du rapport (pur : testable). */
export function collectReview(doc: DocumentModel, meta: { fileName: string; reviewer: string; now?: number }): ReviewData {
  const data: ReviewData = { title: doc.title, fileName: meta.fileName, generatedAt: meta.now ?? Date.now(), reviewer: meta.reviewer, pages: [], changes: [], notes: [], stamps: [] };
  doc.pages.forEach((page, i) => {
    const n = i + 1;
    let changes = 0;
    let ai = 0;
    let notes = 0;
    let openNotes = 0;
    let stamps = 0;
    let annotations = 0;
    for (const el of page.elements) {
      switch (el.type) {
        case 'text': {
          const added = !el.origin && !!el.text.trim();
          if (!isModified(el) && !added) break;
          const rev = lastRevision(el);
          const source = el.provenance?.source ?? rev?.source ?? 'human';
          data.changes.push({
            page: n,
            kind: added ? 'added' : el.text.trim() ? 'modified' : 'deleted',
            before: el.origin?.originalText ?? '',
            after: el.text,
            source: source === 'ai' ? 'ai' : 'human',
            author: rev?.author ?? el.author,
            model: rev?.model ?? el.provenance?.model,
            instruction: rev?.instruction,
            at: el.provenance?.at ?? rev?.at ?? el.createdAt ?? null,
          });
          changes++;
          if (source === 'ai') ai++;
          break;
        }
        case 'note':
          data.notes.push({ page: n, text: el.text, author: el.author, at: el.createdAt, resolved: el.resolved });
          notes++;
          if (!el.resolved) openNotes++;
          break;
        case 'stamp':
          data.stamps.push({ page: n, label: el.label, author: el.author, date: el.date });
          stamps++;
          break;
        default:
          annotations++;
      }
    }
    data.pages.push({ number: n, status: page.status, changes, ai, notes, openNotes, stamps, annotations });
  });
  return data;
}

export function reviewTotals(d: ReviewData) {
  const count = (s: PageStatus) => d.pages.filter((p) => p.status === s).length;
  return {
    pages: d.pages.length,
    approved: count('approved'),
    review: count('review'),
    draft: count('draft'),
    changes: d.changes.length,
    ai: d.changes.filter((c) => c.source === 'ai').length,
    notes: d.notes.length,
    resolved: d.notes.filter((n) => n.resolved).length,
    stamps: d.stamps.length,
    annotations: d.pages.reduce((s, p) => s + p.annotations, 0),
  };
}

const dateTime = (t: number | string | null) => {
  if (t === null || t === '') return '';
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};
const kindLabel = (c: ReviewChange) => (c.kind === 'added' ? 'Texte ajouté' : c.kind === 'deleted' ? 'Texte supprimé' : 'Texte modifié');
const byLabel = (c: ReviewChange) => (c.source === 'ai' ? `Claude${c.author && c.author !== 'Claude' ? ` (accepté par ${c.author})` : ''}` : c.author || 'Relecteur');

/* ------------------------------------------------------------------ */
/* Excel                                                               */
/* ------------------------------------------------------------------ */

export function reviewWorkbook(d: ReviewData): Uint8Array {
  const t = reviewTotals(d);
  return buildXlsx([
    {
      name: 'Synthèse',
      rows: [
        ['Rapport de relecture', d.title],
        ['Fichier', d.fileName],
        ['Établi le', dateTime(d.generatedAt)],
        ['Relecteur', d.reviewer],
        [],
        ['Pages', String(t.pages)],
        ['Validées', String(t.approved)],
        ['À revoir', String(t.review)],
        ['Brouillons', String(t.draft)],
        ['Textes modifiés', String(t.changes)],
        ['dont proposés par Claude', String(t.ai)],
        ['Notes', String(t.notes)],
        ['Notes résolues', String(t.resolved)],
        ['Tampons', String(t.stamps)],
        ['Autres annotations', String(t.annotations)],
      ],
      header: true,
    },
    {
      name: 'Pages',
      header: true,
      rows: [['Page', 'Statut', 'Textes modifiés', 'dont Claude', 'Notes', 'Notes ouvertes', 'Tampons', 'Annotations'], ...d.pages.map((p) => [p.number, STATUS_LABELS[p.status], p.changes, p.ai, p.notes, p.openNotes, p.stamps, p.annotations].map(String))],
    },
    {
      name: 'Modifications',
      header: true,
      textColumns: [2, 3, 6],
      rows: [['Page', 'Type', 'Avant', 'Après', 'Par', 'Modèle', 'Consigne', 'Date'], ...d.changes.map((c) => [String(c.page), kindLabel(c), c.before, c.after, byLabel(c), c.model ?? '', c.instruction ?? '', dateTime(c.at)])],
    },
    {
      name: 'Notes',
      header: true,
      textColumns: [1],
      rows: [['Page', 'Note', 'Auteur', 'Date', 'État'], ...d.notes.map((n) => [String(n.page), n.text, n.author, dateTime(n.at), n.resolved ? 'Résolue' : 'Ouverte'])],
    },
    {
      name: 'Tampons',
      header: true,
      rows: [['Page', 'Tampon', 'Auteur', 'Date'], ...d.stamps.map((s) => [String(s.page), s.label, s.author, dateTime(s.date)])],
    },
  ]);
}

/* ------------------------------------------------------------------ */
/* PDF                                                                 */
/* ------------------------------------------------------------------ */

type Color = [number, number, number];
const INK: Color = [0.07, 0.09, 0.15];
const MUTED: Color = [0.42, 0.45, 0.52];
const RED: Color = [0.8, 0.1, 0.22];
const GREEN: Color = [0.02, 0.5, 0.33];
const ACCENT: Color = [0.31, 0.27, 0.9];
const STATUS_COLORS: Record<PageStatus, Color> = { draft: MUTED, review: [0.8, 0.5, 0.04], approved: GREEN };

type Op =
  | { kind: 'text'; page: number; x: number; y: number; text: string; spec: FontSpec; size: number; color: Color; strike?: boolean }
  | { kind: 'rect'; page: number; x: number; y: number; w: number; h: number; fill?: Color; stroke?: Color; opacity?: number }
  | { kind: 'line'; page: number; x1: number; y1: number; x2: number; y2: number; color: Color; width: number };

/** Mise en page du rapport : ops en coordonnées « depuis le haut », puis rendu. */
export async function reviewPdf(d: ReviewData, fonts: { writer: (doc: PDFDocument) => Writer; regular: FontSpec; bold: FontSpec }): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  const writer = fonts.writer(out);
  const W = 595.28;
  const H = 841.89;
  const M = 48;
  const BOTTOM = H - 56;
  const ops: Op[] = [];
  let page = 0;
  let y = M;
  const t = reviewTotals(d);

  const text = (s: string, x: number, size: number, spec = fonts.regular, color: Color = INK, extra: Partial<Extract<Op, { kind: 'text' }>> = {}) => {
    if (!s) return;
    writer.prepare(spec, s);
    ops.push({ kind: 'text', page, x, y, text: s, spec, size, color, ...extra });
  };
  const width = (s: string, size: number, spec = fonts.regular) => writer.widthOf(spec, s, size);
  const newPage = () => {
    page++;
    y = M;
  };
  const ensure = (h: number) => {
    if (y + h > BOTTOM) newPage();
  };
  /** Découpe en lignes tenant dans `max` (mots trop longs coupés). */
  const wrap = (s: string, size: number, max: number, spec = fonts.regular): string[] => {
    const lines: string[] = [];
    for (const para of s.split('\n')) {
      let line = '';
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const candidate = line ? `${line} ${word}` : word;
        if (width(candidate, size, spec) <= max) {
          line = candidate;
          continue;
        }
        if (line) lines.push(line);
        let w = word;
        while (width(w, size, spec) > max && w.length > 1) {
          let k = w.length - 1;
          while (k > 1 && width(w.slice(0, k), size, spec) > max) k--;
          lines.push(w.slice(0, k));
          w = w.slice(k);
        }
        line = w;
      }
      lines.push(line);
    }
    return lines;
  };
  const heading = (s: string) => {
    ensure(48);
    y += 14;
    text(s, M, 13, fonts.bold, INK);
    y += 6;
    ops.push({ kind: 'line', page, x1: M, y1: y, x2: W - M, y2: y, color: [0.85, 0.86, 0.9], width: 0.6 });
    y += 14;
  };

  // En-tête.
  text('RAPPORT DE RELECTURE', M, 9, fonts.bold, ACCENT);
  y += 26;
  for (const line of wrap(d.title, 20, W - 2 * M, fonts.bold).slice(0, 3)) {
    text(line, M, 20, fonts.bold);
    y += 25;
  }
  text(`${d.fileName ? `${d.fileName} · ` : ''}Établi le ${dateTime(d.generatedAt)}${d.reviewer ? ` · ${d.reviewer}` : ''}`, M, 9.5, fonts.regular, MUTED);
  y += 22;

  // Synthèse : quatre cartes.
  const cards: [string, string, string][] = [
    ['Pages', String(t.pages), `${t.approved} validée${t.approved > 1 ? 's' : ''} · ${t.review} à revoir`],
    ['Textes modifiés', String(t.changes), `${t.ai} par Claude · ${t.changes - t.ai} à la main`],
    ['Notes', String(t.notes), `${t.notes - t.resolved} ouverte${t.notes - t.resolved > 1 ? 's' : ''} · ${t.resolved} résolue${t.resolved > 1 ? 's' : ''}`],
    ['Tampons', String(t.stamps), `${t.annotations} autre${t.annotations > 1 ? 's' : ''} annotation${t.annotations > 1 ? 's' : ''}`],
  ];
  const gap = 10;
  const cw = (W - 2 * M - gap * 3) / 4;
  cards.forEach(([label, value, sub], i) => {
    const x = M + i * (cw + gap);
    ops.push({ kind: 'rect', page, x, y, w: cw, h: 62, fill: [0.96, 0.96, 0.98], stroke: [0.88, 0.89, 0.93] });
    const yy = y;
    y = yy + 16;
    text(label, x + 10, 8.5, fonts.regular, MUTED);
    y = yy + 38;
    text(value, x + 10, 20, fonts.bold);
    y = yy + 53;
    text(wrap(sub, 7.5, cw - 16)[0] ?? '', x + 10, 7.5, fonts.regular, MUTED);
    y = yy;
  });
  y += 62 + 8;

  // Pages.
  heading('Pages');
  const cols = [M, M + 50, M + 140, M + 245, M + 330, M + 400];
  const headers = ['Page', 'Statut', 'Textes modifiés', 'Notes', 'Tampons', 'Annotations'];
  const tableHeader = () => {
    headers.forEach((h, i) => text(h, cols[i], 8, fonts.bold, MUTED));
    y += 14;
  };
  tableHeader();
  const shown = d.pages.length > 120 ? d.pages.filter((p) => p.status !== 'draft' || p.changes || p.notes || p.stamps || p.annotations) : d.pages;
  for (const p of shown) {
    if (y + 16 > BOTTOM) {
      newPage();
      tableHeader();
    }
    text(String(p.number), cols[0], 9.5);
    text(STATUS_LABELS[p.status], cols[1], 9.5, fonts.bold, STATUS_COLORS[p.status]);
    text(p.changes ? `${p.changes}${p.ai ? ` (dont ${p.ai} Claude)` : ''}` : '—', cols[2], 9.5, fonts.regular, p.changes ? INK : MUTED);
    text(p.notes ? `${p.notes}${p.openNotes ? ` (${p.openNotes} ouverte${p.openNotes > 1 ? 's' : ''})` : ''}` : '—', cols[3], 9.5, fonts.regular, p.notes ? INK : MUTED);
    text(p.stamps ? String(p.stamps) : '—', cols[4], 9.5, fonts.regular, p.stamps ? INK : MUTED);
    text(p.annotations ? String(p.annotations) : '—', cols[5], 9.5, fonts.regular, p.annotations ? INK : MUTED);
    y += 6;
    ops.push({ kind: 'line', page, x1: M, y1: y, x2: W - M, y2: y, color: [0.93, 0.93, 0.95], width: 0.4 });
    y += 11;
  }
  if (shown.length < d.pages.length) {
    text(`${d.pages.length - shown.length} page(s) sans relecture ni annotation non listée(s).`, M, 8.5, fonts.regular, MUTED);
    y += 14;
  }

  // Modifications : extrait avant / après.
  if (d.changes.length) {
    heading(`Textes modifiés (${d.changes.length})`);
    for (const c of d.changes) {
      ensure(40);
      text(`Page ${c.page} · ${kindLabel(c)} · ${byLabel(c)}${c.model ? ` · ${c.model}` : ''}${c.at ? ` · ${dateTime(c.at)}` : ''}`, M, 8, fonts.regular, MUTED);
      y += 14;
      const parts: ExcerptPart[] = c.kind === 'added' ? [{ text: c.after, kind: 'added' }] : c.kind === 'deleted' ? [{ text: c.before, kind: 'removed' }] : changeExcerpt(c.before, c.after, 40, 600);
      // Mots placés un à un : supprimés en rouge barrés, ajoutés en vert.
      const size = 10;
      let x = M + 8;
      ops.push({ kind: 'rect', page, x: M, y: y - 9, w: 2, h: 12, fill: c.source === 'ai' ? ACCENT : MUTED });
      for (const part of parts) {
        const color = part.kind === 'removed' ? RED : part.kind === 'added' ? GREEN : INK;
        for (const token of part.text.split(/(\s+)/)) {
          if (!token) continue;
          if (/^\s+$/.test(token)) {
            x += width(' ', size);
            continue;
          }
          const w = width(token, size);
          if (x + w > W - M) {
            y += 14;
            ensure(14);
            x = M + 8;
          }
          text(token, x, size, fonts.regular, color, part.kind === 'removed' ? { strike: true } : {});
          x += w;
        }
      }
      y += 12;
      if (c.instruction) {
        ensure(12);
        text(`Consigne : ${c.instruction}`.slice(0, 160), M + 8, 7.5, fonts.regular, MUTED);
        y += 12;
      }
      y += 6;
    }
  }

  // Notes.
  if (d.notes.length) {
    heading(`Notes (${d.notes.length})`);
    for (const n of d.notes) {
      const lines = wrap(n.text || '(vide)', 9.5, W - 2 * M - 8);
      ensure(16 + lines.length * 13);
      text(`Page ${n.page} · ${n.author || 'Relecteur'} · ${dateTime(n.at)}`, M, 8, fonts.regular, MUTED);
      text(n.resolved ? 'Résolue' : 'Ouverte', W - M - width(n.resolved ? 'Résolue' : 'Ouverte', 8, fonts.bold), 8, fonts.bold, n.resolved ? GREEN : [0.8, 0.5, 0.04]);
      y += 13;
      for (const l of lines) {
        ensure(13);
        text(l, M + 8, 9.5);
        y += 13;
      }
      y += 6;
    }
  }

  // Tampons.
  if (d.stamps.length) {
    heading(`Tampons (${d.stamps.length})`);
    for (const s of d.stamps) {
      ensure(16);
      text(`Page ${s.page}`, M, 9.5);
      text(s.label, M + 60, 9.5, fonts.bold);
      text(`${s.author || ''}${s.date ? ` · ${dateTime(s.date)}` : ''}`, M + 220, 9.5, fonts.regular, MUTED);
      y += 16;
    }
  }

  // Pied de page.
  const total = page + 1;
  const footers: Op[] = [];
  for (let p = 0; p < total; p++) {
    const label = `Page ${p + 1} / ${total}`;
    writer.prepare(fonts.regular, label);
    writer.prepare(fonts.regular, 'Rapport de relecture · Milooze PDF');
    footers.push({ kind: 'text', page: p, x: M, y: H - 28, text: 'Rapport de relecture · Milooze PDF', spec: fonts.regular, size: 7.5, color: MUTED });
    footers.push({ kind: 'text', page: p, x: W - M - writer.widthOf(fonts.regular, label, 7.5), y: H - 28, text: label, spec: fonts.regular, size: 7.5, color: MUTED });
  }

  await writer.embedAll();
  const pages: PDFPage[] = Array.from({ length: total }, () => out.addPage([W, H]));
  for (const op of [...ops, ...footers]) {
    const pg = pages[op.page];
    if (op.kind === 'rect') {
      pg.drawRectangle({ x: op.x, y: H - op.y - op.h, width: op.w, height: op.h, color: op.fill ? rgb(...op.fill) : undefined, borderColor: op.stroke ? rgb(...op.stroke) : undefined, borderWidth: op.stroke ? 0.6 : 0 });
    } else if (op.kind === 'line') {
      pg.drawLine({ start: { x: op.x1, y: H - op.y1 }, end: { x: op.x2, y: H - op.y2 }, thickness: op.width, color: rgb(...op.color) });
    } else {
      writer.show(pg, op.spec, op.text, { x: op.x, y: H - op.y, size: op.size, color: op.color });
      if (op.strike) {
        const w = writer.widthOf(op.spec, op.text, op.size);
        pg.drawLine({ start: { x: op.x, y: H - op.y + op.size * 0.3 }, end: { x: op.x + w, y: H - op.y + op.size * 0.3 }, thickness: 0.7, color: rgb(...op.color) });
      }
    }
  }
  out.setTitle(`Rapport de relecture — ${d.title}`);
  out.setCreator('Milooze PDF');
  out.setProducer('Milooze PDF');
  out.setCreationDate(new Date(d.generatedAt));
  return out.save();
}
