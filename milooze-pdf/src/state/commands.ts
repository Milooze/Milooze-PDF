/**
 * Catalogue des commandes du document. Chaque commande est une recette Immer
 * nommée, appliquée via `useDocStore.apply` : elle est donc annulable,
 * rétablissable et visible dans l'historique.
 */
import type { Draft } from 'immer';
import { clampRectToBounds, normalizeRotation } from '@/engine/geometry';
import { formatDate } from '@/lib/format';
import { uid } from '@/lib/id';
import { getDoc, useDocStore } from './documentStore';
import { authorName } from './settingsStore';
import { blankPage, cloneElement, createShape, createText, pageFromSource } from './factories';
import { autoHeight } from './textOps';
import type {
  Bookmark,
  Branding,
  DocumentMetadata,
  DocumentModel,
  Margins,
  PageElement,
  PageModel,
  PageScale,
  PageStatus,
  Rect,
  SourceDoc,
} from './types';
import { useUiStore } from './uiStore';

export const apply = (label: string, recipe: (d: Draft<DocumentModel>) => void, coalesce?: string) =>
  useDocStore.getState().apply(label, recipe, { coalesce });

export function findPage(d: Draft<DocumentModel>, pageId: string): Draft<PageModel> | undefined {
  return d.pages.find((p) => p.id === pageId);
}

export function findElement(
  doc: DocumentModel,
  elementId: string,
): { page: PageModel; element: PageElement; index: number } | null {
  for (const page of doc.pages) {
    const index = page.elements.findIndex((e) => e.id === elementId);
    if (index >= 0) return { page, element: page.elements[index], index };
  }
  return null;
}

const ELEMENT_NAMES: Record<PageElement['type'], string> = {
  text: 'texte',
  markup: 'annotation',
  note: 'note',
  stamp: 'tampon',
  ink: 'tracé',
  image: 'image',
  shape: 'masque',
  measure: 'mesure',
  link: 'lien',
};

/* ------------------------------------------------------------------ */
/* Signets                                                             */
/* ------------------------------------------------------------------ */

type BookmarkDraft = Draft<Bookmark>;

function bookmarkList(d: Draft<DocumentModel>): BookmarkDraft[] {
  if (!d.bookmarks) d.bookmarks = [];
  return d.bookmarks;
}

function findBookmark(list: BookmarkDraft[] | undefined, id: string): { list: BookmarkDraft[]; index: number } | null {
  if (!list) return null;
  const index = list.findIndex((b) => b.id === id);
  if (index >= 0) return { list, index };
  for (const b of list) {
    const found = findBookmark(b.children, id);
    if (found) return found;
  }
  return null;
}

/** Ajoute un signet de premier niveau, rangé dans l'ordre des pages. */
export function addBookmark(pageId: string, title: string, top?: number): string {
  const id = uid('bm_');
  apply('Ajouter un signet', (d) => {
    const list = bookmarkList(d);
    const order = new Map(d.pages.map((p, i) => [p.id, i]));
    const at = order.get(pageId) ?? 0;
    const bm: Bookmark = { id, title: title.trim() || 'Sans titre', pageId, ...(top !== undefined ? { top } : {}) };
    let pos = list.findIndex((b) => (order.get(b.pageId) ?? Infinity) > at || ((order.get(b.pageId) ?? -1) === at && (b.top ?? 0) > (top ?? 0)));
    if (pos < 0) pos = list.length;
    list.splice(pos, 0, bm);
  });
  return id;
}

export function renameBookmark(id: string, title: string): void {
  const t = title.trim();
  if (!t) return;
  apply('Renommer le signet', (d) => {
    const found = findBookmark(d.bookmarks, id);
    if (found) found.list[found.index].title = t;
  });
}

export function deleteBookmark(id: string): void {
  apply('Supprimer le signet', (d) => {
    const found = findBookmark(d.bookmarks, id);
    if (!found) return;
    // Les sous-signets remontent d'un niveau.
    const [removed] = found.list.splice(found.index, 1);
    if (removed.children?.length) found.list.splice(found.index, 0, ...removed.children);
  });
}

/** Ajoute des signets repris d'un PDF (ouverture, insertion). */
export function appendBookmarks(items: Bookmark[], label = 'Signets du PDF inséré'): void {
  if (!items.length) return;
  apply(label, (d) => {
    bookmarkList(d).push(...(items as BookmarkDraft[]));
  });
}

/** Règle l'échelle de mesure des pages (plans). */
export function setPageScale(pageIds: string[], scale: PageScale | null): void {
  const set = new Set(pageIds);
  apply(pageIds.length > 1 ? `Échelle de ${pageIds.length} pages` : 'Échelle de la page', (d) => {
    for (const page of d.pages) {
      if (!set.has(page.id)) continue;
      if (scale) page.scale = { ...scale };
      else delete page.scale;
    }
  });
}

export function elementName(el: PageElement): string {
  if (el.type === 'measure') return el.kind === 'distance' ? 'mesure de distance' : 'mesure de surface';
  if (el.type === 'markup') return el.kind === 'highlight' ? 'surlignage' : el.kind === 'underline' ? 'soulignement' : 'barré';
  if (el.type === 'ink' && el.signature) return 'signature';
  if (el.type === 'shape' && el.cloud) return 'nuage de révision';
  return ELEMENT_NAMES[el.type];
}

/* ------------------------------------------------------------------ */
/* Éléments                                                            */
/* ------------------------------------------------------------------ */

export function addElement(pageId: string, element: PageElement, label?: string, opts: { select?: boolean } = {}): void {
  const ok = apply(label ?? `Ajouter ${elementName(element)}`, (d) => {
    findPage(d, pageId)?.elements.push(element as Draft<PageElement>);
  });
  if (ok && opts.select !== false) useUiStore.getState().selectElements([element.id], pageId);
}

/** Met à jour un élément par recette ; `coalesce` fusionne les mises à jour rapprochées. */
export function updateElement<T extends PageElement>(
  elementId: string,
  recipe: (el: Draft<T>) => void,
  label = 'Modifier l’élément',
  coalesce?: string,
): void {
  apply(
    label,
    (d) => {
      for (const page of d.pages) {
        const el = page.elements.find((e) => e.id === elementId);
        if (el) {
          recipe(el as Draft<T>);
          return;
        }
      }
    },
    coalesce,
  );
}

export function setElementRects(updates: { id: string; rect: Rect }[], label: string, coalesce?: string): void {
  const map = new Map(updates.map((u) => [u.id, u.rect]));
  apply(
    label,
    (d) => {
      for (const page of d.pages) {
        for (const el of page.elements) {
          const r = map.get(el.id);
          if (r) el.rect = clampRectToBounds(r, page.width, page.height);
        }
      }
    },
    coalesce,
  );
}

/** Déplace des éléments d'un delta, avec leur masque éventuel quand `withMask`. */
export function nudgeElements(ids: string[], dx: number, dy: number, coalesce?: string): void {
  const set = new Set(ids);
  apply(
    'Déplacer',
    (d) => {
      for (const page of d.pages) {
        for (const el of page.elements) {
          if (!set.has(el.id) || el.locked) continue;
          el.rect = clampRectToBounds({ ...el.rect, x: el.rect.x + dx, y: el.rect.y + dy }, page.width, page.height);
        }
      }
    },
    coalesce,
  );
}

export function deleteElements(ids: string[]): void {
  if (!ids.length) return;
  const set = new Set(ids);
  const ok = apply(ids.length > 1 ? `Supprimer ${ids.length} éléments` : 'Supprimer l’élément', (d) => {
    for (const page of d.pages) page.elements = page.elements.filter((e) => !set.has(e.id));
  });
  if (ok) useUiStore.getState().selectElements([]);
}

export function duplicateElements(ids: string[]): string[] {
  const doc = getDoc();
  if (!doc || !ids.length) return [];
  const created: { pageId: string; el: PageElement }[] = [];
  for (const id of ids) {
    const found = findElement(doc, id);
    if (!found) continue;
    const copy = cloneElement(found.element);
    if (copy.type === 'text') {
      copy.mask = null;
      copy.origin = null;
    }
    copy.rect = clampRectToBounds(copy.rect, found.page.width, found.page.height);
    created.push({ pageId: found.page.id, el: copy });
  }
  apply(created.length > 1 ? `Dupliquer ${created.length} éléments` : 'Dupliquer', (d) => {
    for (const { pageId, el } of created) findPage(d, pageId)?.elements.push(el as Draft<PageElement>);
  });
  const newIds = created.map((c) => c.el.id);
  if (newIds.length) useUiStore.getState().selectElements(newIds, created[0].pageId);
  return newIds;
}

export function reorderElement(elementId: string, where: 'front' | 'back' | 'forward' | 'backward'): void {
  const labels = { front: 'Premier plan', back: 'Arrière-plan', forward: 'Avancer', backward: 'Reculer' };
  apply(labels[where], (d) => {
    for (const page of d.pages) {
      const i = page.elements.findIndex((e) => e.id === elementId);
      if (i < 0) continue;
      const [el] = page.elements.splice(i, 1);
      const target =
        where === 'front'
          ? page.elements.length
          : where === 'back'
            ? 0
            : where === 'forward'
              ? Math.min(page.elements.length, i + 1)
              : Math.max(0, i - 1);
      page.elements.splice(target, 0, el);
      return;
    }
  });
}

export function setElementsLocked(ids: string[], locked: boolean): void {
  const set = new Set(ids);
  apply(locked ? 'Verrouiller' : 'Déverrouiller', (d) => {
    for (const page of d.pages) for (const el of page.elements) if (set.has(el.id)) el.locked = locked;
  });
}

/* ------------------------------------------------------------------ */
/* Pages                                                               */
/* ------------------------------------------------------------------ */

export function movePage(fromIndex: number, toIndex: number): void {
  if (fromIndex === toIndex) return;
  apply(`Déplacer la page ${fromIndex + 1} → ${toIndex + 1}`, (d) => {
    const [page] = d.pages.splice(fromIndex, 1);
    d.pages.splice(toIndex, 0, page);
  });
}

/** Déplace un ensemble de pages (dans l'ordre courant) avant la page `beforeId` (ou à la fin). */
export function movePages(ids: string[], targetIndex: number): void {
  const doc = getDoc();
  if (!doc) return;
  const set = new Set(ids);
  const moving = doc.pages.filter((p) => set.has(p.id));
  if (!moving.length) return;
  apply(moving.length > 1 ? `Déplacer ${moving.length} pages` : 'Déplacer la page', (d) => {
    const kept = d.pages.filter((p) => !set.has(p.id));
    const before = d.pages.slice(0, targetIndex).filter((p) => !set.has(p.id)).length;
    const movingDraft = d.pages.filter((p) => set.has(p.id));
    kept.splice(before, 0, ...movingDraft);
    d.pages = kept;
  });
}

export function deletePages(ids: string[]): boolean {
  const doc = getDoc();
  if (!doc) return false;
  const set = new Set(ids);
  if (doc.pages.every((p) => set.has(p.id))) return false;
  const firstIndex = doc.pages.findIndex((p) => set.has(p.id));
  const ok = apply(ids.length > 1 ? `Supprimer ${ids.length} pages` : 'Supprimer la page', (d) => {
    d.pages = d.pages.filter((p) => !set.has(p.id));
  });
  if (ok) {
    const after = getDoc()!;
    const next = after.pages[Math.min(firstIndex, after.pages.length - 1)];
    const ui = useUiStore.getState();
    ui.setSelectedPages([]);
    ui.selectElements([]);
    if (next) ui.setActivePage(next.id);
  }
  return ok;
}

export function duplicatePages(ids: string[]): void {
  const set = new Set(ids);
  apply(ids.length > 1 ? `Dupliquer ${ids.length} pages` : 'Dupliquer la page', (d) => {
    const out: Draft<PageModel>[] = [];
    for (const p of d.pages) {
      out.push(p);
      if (set.has(p.id)) {
        const copy = JSON.parse(JSON.stringify(p)) as PageModel;
        copy.id = uid('pg_');
        copy.elements = copy.elements.map((e) => ({ ...e, id: uid('el_') }));
        out.push(copy as Draft<PageModel>);
      }
    }
    d.pages = out;
  });
}

export function rotatePages(ids: string[], delta: 90 | -90 | 180): void {
  const set = new Set(ids);
  const label = delta === 90 ? 'Rotation horaire' : delta === -90 ? 'Rotation antihoraire' : 'Retourner';
  apply(ids.length > 1 ? `${label} (${ids.length} pages)` : label, (d) => {
    for (const p of d.pages) if (set.has(p.id)) p.rotation = normalizeRotation(p.rotation + delta);
  });
}

export function setPageCrop(pageId: string, crop: Margins, coalesce?: string): void {
  apply(
    'Recadrer la page',
    (d) => {
      const p = findPage(d, pageId);
      if (!p) return;
      const max = (v: number, total: number) => Math.max(0, Math.min(v, total - 36));
      p.crop = {
        top: max(crop.top, p.height - crop.bottom),
        bottom: max(crop.bottom, p.height - crop.top),
        left: max(crop.left, p.width - crop.right),
        right: max(crop.right, p.width - crop.left),
      };
    },
    coalesce,
  );
}

const STATUS_LABEL: Record<PageStatus, string> = { draft: 'brouillon', review: 'à réviser', approved: 'approuvée' };

export function setPageStatus(ids: string[], status: PageStatus): void {
  const set = new Set(ids);
  apply(`Statut : ${STATUS_LABEL[status]}`, (d) => {
    for (const p of d.pages) if (set.has(p.id)) p.status = status;
  });
}

export function insertPages(pages: PageModel[], atIndex: number, label: string): void {
  const ok = apply(label, (d) => {
    d.pages.splice(Math.max(0, Math.min(atIndex, d.pages.length)), 0, ...(pages as Draft<PageModel>[]));
  });
  if (ok && pages[0]) useUiStore.getState().scrollToPage(pages[0].id);
}

export function insertBlankPage(atIndex: number, size?: { width: number; height: number }): void {
  const doc = getDoc();
  const ref = doc?.pages[Math.max(0, atIndex - 1)] ?? doc?.pages[0];
  const width = size?.width ?? ref?.width ?? 595.28;
  const height = size?.height ?? ref?.height ?? 841.89;
  insertPages([blankPage(width, height, 'Page vierge')], atIndex, 'Insérer une page vierge');
}

export function insertSourcePages(source: SourceDoc, atIndex: number): void {
  const pages = source.pages.map((_, i) => pageFromSource(source, i));
  insertPages(pages, atIndex, `Insérer ${pages.length} page${pages.length > 1 ? 's' : ''} de « ${source.name} »`);
}

export type TemplateId = 'cover' | 'notes' | 'summary';

export const TEMPLATES: { id: TemplateId; name: string; description: string }[] = [
  { id: 'cover', name: 'Page de garde', description: 'Titre, sous-titre, auteur et date, prêts à éditer.' },
  { id: 'notes', name: 'Notes de révision', description: 'Page lignée pour consigner les remarques de relecture.' },
  {
    id: 'summary',
    name: 'Synthèse des modifications',
    description: 'Récapitulatif généré : corrections, notes et statut des pages.',
  },
];

function buildTemplate(id: TemplateId, doc: DocumentModel, width: number, height: number): PageModel {
  const author = authorName();
  const m = 64;
  const page = blankPage(width, height, TEMPLATES.find((t) => t.id === id)!.name);
  const w = width - m * 2;
  const today = formatDate(Date.now());
  // Les hauteurs suivent la composition réelle : un titre long repousse le sous-titre.
  const fitted = (el: ReturnType<typeof createText>) => {
    el.rect.h = autoHeight(el.text, el.style, el.rect.w, el.runs);
    return el;
  };
  if (id === 'cover') {
    const title = fitted(
      createText({ x: m, y: height * 0.34, w, h: 40 }, author, doc.title || 'Titre du document', {
        fontSize: 30,
        fontWeight: 700,
        lineHeight: 1.15,
        color: '#0F172A',
      }),
    );
    const subtitle = fitted(
      createText({ x: m, y: title.rect.y + title.rect.h + 14, w, h: 20 }, author, doc.metadata.subject || 'Sous-titre ou objet du document', {
        fontSize: 15,
        color: '#475569',
      }),
    );
    const footer = fitted(
      createText({ x: m, y: 0, w, h: 30 }, author, `${doc.metadata.author || author}\n${today}`, { fontSize: 10.5, color: '#334155', lineHeight: 1.5 }),
    );
    footer.rect.y = height - m - footer.rect.h;
    page.elements.push(createShape({ x: m, y: title.rect.y - 22, w: 56, h: 4 }, author, '#6366F1'), title, subtitle, footer);
  } else if (id === 'notes') {
    page.elements.push(
      createText({ x: m, y: m, w, h: 30 }, author, 'Notes de révision', { fontSize: 20, fontWeight: 700, color: '#0F172A' }),
      createText({ x: m, y: m + 32, w, h: 18 }, author, `${doc.title} · ${today}`, { fontSize: 9.5, color: '#64748B' }),
    );
    for (let y = m + 80; y < height - m; y += 24) {
      page.elements.push(createShape({ x: m, y, w, h: 0.6 }, author, '#CBD5E1'));
    }
  } else {
    const lines: string[] = [];
    let edits = 0;
    let notes = 0;
    doc.pages.forEach((p, i) => {
      const texts = p.elements.filter((e) => e.type === 'text' && e.origin);
      const pageNotes = p.elements.filter((e) => e.type === 'note');
      edits += texts.length;
      notes += pageNotes.length;
      const parts: string[] = [];
      if (texts.length) parts.push(`${texts.length} correction${texts.length > 1 ? 's' : ''}`);
      if (pageNotes.length) parts.push(`${pageNotes.length} note${pageNotes.length > 1 ? 's' : ''}`);
      parts.push(STATUS_LABEL[p.status]);
      lines.push(`Page ${i + 1} — ${parts.join(' · ')}`);
      for (const n of pageNotes) if (n.type === 'note' && n.text.trim()) lines.push(`   • ${n.text.trim().replace(/\s+/g, ' ')}`);
    });
    page.elements.push(
      createText({ x: m, y: m, w, h: 30 }, author, 'Synthèse des modifications', { fontSize: 20, fontWeight: 700, color: '#0F172A' }),
      createText(
        { x: m, y: m + 34, w, h: 18 },
        author,
        `${doc.pages.length} pages · ${edits} correction${edits > 1 ? 's' : ''} de texte · ${notes} note${notes > 1 ? 's' : ''} · ${today}`,
        { fontSize: 9.5, color: '#64748B' },
      ),
      createText({ x: m, y: m + 70, w, h: height - m * 2 - 70 }, author, lines.join('\n'), {
        fontSize: 10,
        lineHeight: 1.55,
        color: '#1E293B',
      }),
    );
  }
  for (const el of page.elements) if (el.type === 'text') el.rect.h = autoHeight(el.text, el.style, el.rect.w, el.runs);
  return page;
}

export function insertTemplate(id: TemplateId, atIndex: number): void {
  const doc = getDoc();
  if (!doc) return;
  const ref = doc.pages[0];
  const page = buildTemplate(id, doc, ref?.width ?? 595.28, ref?.height ?? 841.89);
  insertPages([page], atIndex, `Insérer : ${page.label}`);
}

/* ------------------------------------------------------------------ */
/* Document                                                            */
/* ------------------------------------------------------------------ */

export function setTitle(title: string): void {
  apply('Renommer le document', (d) => {
    d.title = title.trim() || d.title;
  });
}

export function updateBranding(recipe: (b: Draft<Branding>) => void, label = 'Modifier l’image de marque', coalesce?: string): void {
  apply(label, (d) => recipe(d.branding), coalesce ?? 'branding');
}

export function updateMetadata(patch: Partial<DocumentMetadata>): void {
  apply('Modifier les métadonnées', (d) => Object.assign(d.metadata, patch), 'metadata');
}
