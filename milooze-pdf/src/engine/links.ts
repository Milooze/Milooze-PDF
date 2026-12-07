/**
 * Signets (plan du document) et liens.
 *
 * - Lecture du plan d'un PDF source (pdf.js) : titre, page, position.
 * - Export : les liens internes des pages copiées pointent vers des objets
 *   page de la source ; copiés tels quels, ils dupliqueraient ces pages en
 *   objets orphelins et ne mèneraient nulle part. Ils sont donc détachés avant
 *   la copie (page source notée à part, destinations nommées résolues), puis
 *   rattachés aux pages exportées — ou retirés si leur cible n'est pas exportée.
 * - Écriture du plan (/Outlines) et des liens ajoutés (annotations /Link).
 */
import {
  PDFArray,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  PDFRef,
  PDFString,
  type PDFContext,
  type PDFDocument,
  type PDFObject,
  type PDFPage,
} from 'pdf-lib';
import type { PDFDocumentProxy } from './pdfjs';

/* ------------------------------------------------------------------ */
/* Lecture du plan (pdf.js)                                            */
/* ------------------------------------------------------------------ */

export interface OutlineEntry {
  title: string;
  /** Index de page dans la source (null : destination introuvable). */
  pageIndex: number | null;
  /** Position (points depuis le haut de la page, espace d'affichage d'origine). */
  top?: number;
  children: OutlineEntry[];
}

interface PdfjsOutlineItem {
  title: string;
  dest: string | unknown[] | null;
  items: PdfjsOutlineItem[];
}

/** Plan du document source, destinations résolues en pages. */
export async function readOutline(doc: PDFDocumentProxy): Promise<OutlineEntry[]> {
  const outline = ((await doc.getOutline().catch(() => null)) ?? []) as PdfjsOutlineItem[];
  const resolve = async (dest: PdfjsOutlineItem['dest']): Promise<{ pageIndex: number | null; top?: number }> => {
    try {
      const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
      if (!Array.isArray(explicit) || !explicit.length) return { pageIndex: null };
      const target = explicit[0];
      const pageIndex = typeof target === 'number' ? target : await doc.getPageIndex(target as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
      const kind = (explicit[1] as { name?: string } | undefined)?.name;
      let top: number | undefined;
      const y = kind === 'XYZ' ? explicit[3] : kind === 'FitH' || kind === 'FitBH' ? explicit[2] : null;
      if (typeof y === 'number') {
        const page = await doc.getPage(pageIndex + 1);
        const [, y0, , y1] = page.view as number[];
        // Pages sans rotation : y utilisateur → distance depuis le haut.
        if (!page.rotate) top = Math.max(0, Math.min(y1 - y0, y1 - y));
      }
      return { pageIndex, top };
    } catch {
      return { pageIndex: null };
    }
  };
  const walk = async (items: PdfjsOutlineItem[], depth: number): Promise<OutlineEntry[]> => {
    const out: OutlineEntry[] = [];
    for (const it of items.slice(0, 2000)) {
      const { pageIndex, top } = await resolve(it.dest);
      out.push({ title: (it.title ?? '').replace(/\s+/g, ' ').trim() || 'Sans titre', pageIndex, top, children: depth < 8 ? await walk(it.items ?? [], depth + 1) : [] });
    }
    return out;
  };
  return walk(outline, 0);
}

/* ------------------------------------------------------------------ */
/* Liens internes des pages copiées                                    */
/* ------------------------------------------------------------------ */

const MZ_SRC = PDFName.of('MZSrc');
const MZ_PAGE = PDFName.of('MZPage');
const MZ_TAIL = PDFName.of('MZTail');

function lookup(ctx: PDFContext, o: PDFObject | undefined): PDFObject | undefined {
  return o instanceof PDFRef ? ctx.lookup(o) : o;
}

function textOf(o: PDFObject | undefined): string | null {
  if (o instanceof PDFString || o instanceof PDFHexString) return o.decodeText();
  if (o instanceof PDFName) return o.decodeText();
  return null;
}

/** Recherche d'un nom dans un arbre de noms (/Names, /Kids, /Limits). */
function nameTreeLookup(ctx: PDFContext, node: PDFDict | undefined, key: string, depth = 0): PDFObject | undefined {
  if (!node || depth > 32) return undefined;
  const names = lookup(ctx, node.get(PDFName.of('Names')));
  if (names instanceof PDFArray) {
    for (let i = 0; i + 1 < names.size(); i += 2) if (textOf(lookup(ctx, names.get(i))) === key) return lookup(ctx, names.get(i + 1));
  }
  const kids = lookup(ctx, node.get(PDFName.of('Kids')));
  if (kids instanceof PDFArray) {
    for (let i = 0; i < kids.size(); i++) {
      const kid = lookup(ctx, kids.get(i));
      if (!(kid instanceof PDFDict)) continue;
      const limits = lookup(ctx, kid.get(PDFName.of('Limits')));
      if (limits instanceof PDFArray && limits.size() === 2) {
        const lo = textOf(lookup(ctx, limits.get(0))) ?? '';
        const hi = textOf(lookup(ctx, limits.get(1))) ?? '';
        if (key < lo || key > hi) continue;
      }
      const found = nameTreeLookup(ctx, kid, key, depth + 1);
      if (found) return found;
    }
  }
  return undefined;
}

/** Destination explicite (tableau) d'une destination éventuellement nommée. */
function explicitDest(doc: PDFDocument, dest: PDFObject | undefined): PDFArray | null {
  const ctx = doc.context;
  let d = lookup(ctx, dest);
  const name = textOf(d);
  if (name !== null) {
    const names = lookup(ctx, doc.catalog.get(PDFName.of('Names')));
    const tree = names instanceof PDFDict ? lookup(ctx, names.get(PDFName.of('Dests'))) : undefined;
    d = nameTreeLookup(ctx, tree instanceof PDFDict ? tree : undefined, name);
    if (!d) {
      const old = lookup(ctx, doc.catalog.get(PDFName.of('Dests')));
      if (old instanceof PDFDict) d = lookup(ctx, old.get(PDFName.of(name)));
    }
  }
  if (d instanceof PDFDict) d = lookup(ctx, d.get(PDFName.of('D')));
  return d instanceof PDFArray ? d : null;
}

/**
 * Avant la copie des pages d'une source : chaque lien interne est réduit à
 * des marques (source, index de page, fin de la destination) sans référence
 * d'objet page.
 */
export function detachInternalLinks(doc: PDFDocument, sourceId: string): number {
  const ctx = doc.context;
  const pages = doc.getPages();
  const indexOf = new Map(pages.map((p, i) => [p.ref.toString(), i]));
  let n = 0;
  for (const page of pages) {
    const annots = lookup(ctx, page.node.get(PDFName.of('Annots')));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = lookup(ctx, annots.get(i));
      if (!(a instanceof PDFDict) || textOf(a.get(PDFName.of('Subtype'))) !== 'Link') continue;
      let dest: PDFObject | undefined = a.get(PDFName.of('Dest'));
      const action = lookup(ctx, a.get(PDFName.of('A')));
      const isGoTo = action instanceof PDFDict && textOf(action.get(PDFName.of('S'))) === 'GoTo';
      if (!dest && isGoTo) dest = action.get(PDFName.of('D'));
      if (!dest) continue;
      const explicit = explicitDest(doc, dest);
      const target = explicit?.get(0);
      const index = target instanceof PDFRef ? indexOf.get(target.toString()) : target instanceof PDFNumber ? target.asNumber() : undefined;
      a.delete(PDFName.of('Dest'));
      if (isGoTo) a.delete(PDFName.of('A'));
      if (index === undefined || !explicit) {
        // Cible illisible : le lien est neutralisé plutôt que de pointer dans le vide.
        a.set(MZ_PAGE, PDFNumber.of(-1));
        continue;
      }
      const tail = PDFArray.withContext(ctx);
      for (let k = 1; k < explicit.size(); k++) {
        const v = lookup(ctx, explicit.get(k));
        tail.push(v instanceof PDFName || v instanceof PDFNumber ? v : PDFNull);
      }
      a.set(MZ_SRC, PDFString.of(sourceId));
      a.set(MZ_PAGE, PDFNumber.of(index));
      a.set(MZ_TAIL, tail);
      n++;
    }
  }
  return n;
}

/**
 * Après la composition : chaque lien marqué est rattaché à la page exportée
 * qui copie sa page cible, ou retiré si cette page n'est pas exportée.
 */
export function attachInternalLinks(out: PDFDocument, pages: PDFPage[], targetOf: (sourceId: string, index: number) => PDFRef | null): { kept: number; dropped: number } {
  const ctx = out.context;
  let kept = 0;
  let dropped = 0;
  for (const page of pages) {
    const annots = lookup(ctx, page.node.get(PDFName.of('Annots')));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = annots.size() - 1; i >= 0; i--) {
      const a = lookup(ctx, annots.get(i));
      if (!(a instanceof PDFDict) || !a.has(MZ_PAGE)) continue;
      const src = textOf(a.get(MZ_SRC));
      const idx = (a.get(MZ_PAGE) as PDFNumber).asNumber();
      const tail = lookup(ctx, a.get(MZ_TAIL));
      a.delete(MZ_SRC);
      a.delete(MZ_PAGE);
      a.delete(MZ_TAIL);
      const ref = src !== null && idx >= 0 ? targetOf(src, idx) : null;
      if (!ref) {
        annots.remove(i);
        dropped++;
        continue;
      }
      const dest = PDFArray.withContext(ctx);
      dest.push(ref);
      if (tail instanceof PDFArray && tail.size()) for (let k = 0; k < tail.size(); k++) dest.push(tail.get(k));
      else dest.push(PDFName.of('Fit'));
      a.set(PDFName.of('Dest'), dest);
      kept++;
    }
  }
  return { kept, dropped };
}

/* ------------------------------------------------------------------ */
/* Écriture : plan et liens ajoutés                                    */
/* ------------------------------------------------------------------ */

export interface OutlineNode {
  title: string;
  /** Destination : page exportée et, si connue, ordonnée utilisateur du haut. */
  page: PDFRef;
  top?: number;
  children: OutlineNode[];
}

function destArray(ctx: PDFContext, page: PDFRef, top?: number): PDFArray {
  const d = PDFArray.withContext(ctx);
  d.push(page);
  if (top === undefined) d.push(PDFName.of('Fit'));
  else {
    d.push(PDFName.of('XYZ'));
    d.push(PDFNull);
    d.push(PDFNumber.of(Math.round(top * 100) / 100));
    d.push(PDFNull);
  }
  return d;
}

/** Plan du document (/Outlines) ; le lecteur l'affiche à l'ouverture. */
export function writeOutline(out: PDFDocument, nodes: OutlineNode[]): number {
  if (!nodes.length) return 0;
  const ctx = out.context;
  let count = 0;
  const build = (items: OutlineNode[], parent: PDFRef): { first: PDFRef; last: PDFRef; visible: number } => {
    const refs = items.map(() => ctx.nextRef());
    let visible = 0;
    items.forEach((it, i) => {
      count++;
      const dict = ctx.obj({}) as PDFDict;
      dict.set(PDFName.of('Title'), PDFHexString.fromText(it.title));
      dict.set(PDFName.of('Parent'), parent);
      if (i > 0) dict.set(PDFName.of('Prev'), refs[i - 1]);
      if (i < items.length - 1) dict.set(PDFName.of('Next'), refs[i + 1]);
      dict.set(PDFName.of('Dest'), destArray(ctx, it.page, it.top));
      if (it.children.length) {
        const sub = build(it.children, refs[i]);
        dict.set(PDFName.of('First'), sub.first);
        dict.set(PDFName.of('Last'), sub.last);
        // Sous-niveaux repliés (compte négatif) : plan lisible d'emblée.
        dict.set(PDFName.of('Count'), PDFNumber.of(-sub.visible));
      }
      ctx.assign(refs[i], dict);
      visible++;
    });
    return { first: refs[0], last: refs[refs.length - 1], visible };
  };
  const rootRef = ctx.nextRef();
  const top = build(nodes, rootRef);
  ctx.assign(rootRef, ctx.obj({ Type: 'Outlines', First: top.first, Last: top.last, Count: top.visible }));
  out.catalog.set(PDFName.of('Outlines'), rootRef);
  out.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'));
  return count;
}

/** Lien ajouté : rectangle en espace utilisateur, vers une adresse web ou une page. */
export function addLinkAnnotation(out: PDFDocument, page: PDFPage, rect: [number, number, number, number], target: { url: string } | { page: PDFRef; top?: number }): void {
  const ctx = out.context;
  const dict = ctx.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: rect.map((v) => Math.round(v * 100) / 100),
    Border: [0, 0, 0],
    // Imprimable (exigé par PDF/A).
    F: 4,
  }) as PDFDict;
  if ('url' in target) dict.set(PDFName.of('A'), ctx.obj({ S: 'URI', URI: PDFString.of(target.url) }));
  else dict.set(PDFName.of('Dest'), destArray(ctx, target.page, target.top));
  dict.set(PDFName.of('P'), page.ref);
  const ref = ctx.register(dict);
  const annots = lookup(ctx, page.node.get(PDFName.of('Annots')));
  if (annots instanceof PDFArray) annots.push(ref);
  else page.node.set(PDFName.of('Annots'), ctx.obj([ref]));
}

/* ------------------------------------------------------------------ */
/* Détection d'adresses dans le texte                                  */
/* ------------------------------------------------------------------ */

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>()"«»]+[^\s<>()"«».,;:!?'’]/gi;
const MAIL_RE = /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g;

/** Adresses web et courriels d'un texte, normalisés en URL. */
export function findUrls(text: string): { start: number; end: number; url: string }[] {
  const out: { start: number; end: number; url: string }[] = [];
  for (const m of text.matchAll(URL_RE)) {
    const raw = m[0];
    out.push({ start: m.index!, end: m.index! + raw.length, url: /^www\./i.test(raw) ? `https://${raw}` : raw });
  }
  for (const m of text.matchAll(MAIL_RE)) {
    if (out.some((u) => m.index! >= u.start && m.index! < u.end)) continue;
    out.push({ start: m.index!, end: m.index! + m[0].length, url: `mailto:${m[0]}` });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Cible d'un lien déduite du texte qu'il couvre (adresse, « page 12 », « p. 12 »). */
export function guessLinkTarget(text: string): { url: string } | { pageNumber: number } | null {
  const url = findUrls(text)[0];
  if (url) return { url: url.url };
  const page = /\b(?:page|p\.)\s*(\d{1,4})\b/i.exec(text);
  if (page) return { pageNumber: Number(page[1]) };
  return null;
}
