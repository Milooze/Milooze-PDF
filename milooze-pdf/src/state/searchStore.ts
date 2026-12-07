/**
 * Rechercher et remplacer dans tout le document (Ctrl/⌘ F).
 *
 * La recherche parcourt les pages une à une (texte d'origine et couche
 * d'édition) et publie ses résultats au fil de l'eau ; elle est relancée quand
 * la requête, les options ou le document changent. Le remplacement passe par
 * le moteur d'édition : un bloc d'origine est converti en bloc éditable à
 * l'identique (police, couleur, corps), puis seule l'occurrence change ; ses
 * glyphes d'origine sont effacés du flux comme pour une saisie à la main.
 */
import type { Draft } from 'immer';
import { create } from 'zustand';
import { spliceRich } from '@/engine/richText';
import { findAll, matchCasing, searchPage, searchPattern, type SearchMatch, type SearchOptions } from '@/engine/search';
import { extractPageText } from '@/engine/text';
import { apply, findPage } from './commands';
import { getDoc, useDocStore } from './documentStore';
import { noteRevision } from './revisions';
import { authorName } from './settingsStore';
import { setElementRich, textElementFromBlock } from './textOps';
import { toast } from './toastStore';
import type { PageModel, Rect, TextElement } from './types';
import { useUiStore } from './uiStore';

interface SearchState {
  open: boolean;
  replaceOpen: boolean;
  query: string;
  replacement: string;
  options: SearchOptions;
  matches: SearchMatch[];
  /** Résultat courant (-1 : aucun). */
  current: number;
  searching: boolean;
  /** Pages parcourues / total (progression sur les gros documents). */
  scanned: number;
  total: number;
  /** Nombre de focus demandés sur le champ (ouverture répétée par Ctrl+F). */
  focusNonce: number;
  replacing: boolean;
}

export const useSearch = create<SearchState>()(() => ({
  open: false,
  replaceOpen: false,
  query: '',
  replacement: '',
  options: { matchCase: false, wholeWord: false },
  matches: [],
  current: -1,
  searching: false,
  scanned: 0,
  total: 0,
  focusNonce: 0,
  replacing: false,
}));

const set = useSearch.setState;
const get = useSearch.getState;

export function openSearch(replace = false): void {
  const s = get();
  set({ open: true, replaceOpen: replace || s.replaceOpen, focusNonce: s.focusNonce + 1 });
  // Texte sélectionné dans la page : il devient la requête.
  const selected = typeof window !== 'undefined' ? window.getSelection()?.toString().trim() : '';
  if (selected && selected.length < 120 && !selected.includes('\n')) setQuery(selected);
  else if (s.query) scheduleSearch(0);
}

export function closeSearch(): void {
  cancelRun();
  set({ open: false, matches: [], current: -1, searching: false });
}

export function setQuery(query: string): void {
  set({ query });
  scheduleSearch(140);
}

export function setReplacement(replacement: string): void {
  set({ replacement });
}

export function setSearchOptions(patch: Partial<SearchOptions>): void {
  set((s) => ({ options: { ...s.options, ...patch } }));
  scheduleSearch(0);
}

export function toggleReplace(): void {
  set((s) => ({ replaceOpen: !s.replaceOpen }));
}

/* ------------------------------------------------------------------ */
/* Recherche                                                           */
/* ------------------------------------------------------------------ */

let timer: ReturnType<typeof setTimeout> | null = null;
let run = 0;

function cancelRun() {
  run++;
  if (timer) clearTimeout(timer);
  timer = null;
}

function scheduleSearch(delay: number) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void runSearch();
  }, delay);
}

/** Lance (ou relance) la recherche sur tout le document. */
export async function runSearch(): Promise<void> {
  const id = ++run;
  const { query, options, open } = get();
  const doc = getDoc();
  const pattern = searchPattern(query, options);
  if (!open || !doc || !pattern) {
    set({ matches: [], current: -1, searching: false, scanned: 0, total: 0 });
    return;
  }
  const previous = get().matches[get().current];
  set({ searching: true, scanned: 0, total: doc.pages.length });
  const all: SearchMatch[] = [];
  let lastPublish = 0;
  for (const [i, page] of doc.pages.entries()) {
    const text = page.source ? await extractPageText(page.source.sourceId, page.source.index).catch(() => null) : null;
    if (id !== run) return;
    all.push(...searchPage(page, i, text, pattern, options));
    // Publication au fil de l'eau (gros documents), sans rendu à chaque page.
    const now = performance.now();
    if (now - lastPublish > 120 || i === doc.pages.length - 1) {
      lastPublish = now;
      set({ matches: [...all], scanned: i + 1, current: pickCurrent(all, previous) });
    }
  }
  if (id !== run) return;
  const current = pickCurrent(all, previous);
  set({ matches: all, current, searching: false, scanned: doc.pages.length });
  // Premier résultat d'une nouvelle recherche : on s'y rend.
  if (!previous && current >= 0) reveal(all[current]);
}

/** Garde le résultat courant après une relance (même occurrence, sinon la suivante sur la même page). */
function pickCurrent(all: SearchMatch[], previous: SearchMatch | undefined): number {
  if (!all.length) return -1;
  if (!previous) return 0;
  const same = all.findIndex((m) => m.key === previous.key);
  if (same >= 0) return same;
  const after = all.findIndex((m) => m.pageIndex > previous.pageIndex || (m.pageIndex === previous.pageIndex && (m.rects[0].y > previous.rects[0].y + 0.5 || (Math.abs(m.rects[0].y - previous.rects[0].y) <= 0.5 && m.rects[0].x >= previous.rects[0].x))));
  return after >= 0 ? after : 0;
}

// Le document change (saisie, remplacement, annulation) : résultats à jour.
let lastRevision = 0;
useDocStore.subscribe((s) => {
  if (s.revision === lastRevision) return;
  lastRevision = s.revision;
  if (get().open && get().query.trim()) scheduleSearch(250);
});

/* ------------------------------------------------------------------ */
/* Navigation                                                          */
/* ------------------------------------------------------------------ */

function reveal(m: SearchMatch | undefined) {
  if (!m) return;
  useUiStore.getState().scrollToRect(m.pageId, unionOf(m.rects));
}

function unionOf(rects: Rect[]): Rect {
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.w));
  const y1 = Math.max(...rects.map((r) => r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function goToMatch(index: number): void {
  const { matches } = get();
  if (!matches.length) return;
  const i = ((index % matches.length) + matches.length) % matches.length;
  set({ current: i });
  reveal(matches[i]);
}

export const nextMatch = () => goToMatch(get().current + 1);
export const prevMatch = () => goToMatch(get().current - 1);

/* ------------------------------------------------------------------ */
/* Remplacement                                                        */
/* ------------------------------------------------------------------ */

interface Plan {
  /** Blocs d'origine convertis (nouveaux éléments), par page. */
  added: { pageId: string; el: TextElement }[];
  /** Éléments existants modifiés. */
  updated: { id: string; text: string; runs: TextElement['runs'] }[];
  count: number;
}

/** Remplace, dans un texte riche, les occurrences choisies (de la dernière à la première). */
function replaceIn(
  el: Pick<TextElement, 'text' | 'runs' | 'style'>,
  ranges: [number, number][],
  replacement: string,
  matchCase: boolean,
): { text: string; runs: TextElement['runs'] } {
  let text = el.text;
  let runs = el.runs;
  for (const [a, b] of [...ranges].sort((p, q) => q[0] - p[0])) {
    const next = spliceRich(text, runs, el.style, a, b, { text: matchCasing(text.slice(a, b), replacement, matchCase) });
    text = next.text;
    runs = next.runs;
  }
  return { text, runs };
}

/** Prépare le remplacement des résultats donnés (blocs convertis à l'identique). */
async function plan(matches: SearchMatch[], replacement: string): Promise<Plan> {
  const doc = getDoc();
  const { query, options } = get();
  const pattern = searchPattern(query, options);
  const out: Plan = { added: [], updated: [], count: 0 };
  if (!doc || !pattern) return out;
  const author = authorName();
  // Regroupement par bloc / élément.
  const groups = new Map<string, SearchMatch[]>();
  for (const m of matches) {
    const k = `${m.pageId}|${m.kind}|${m.targetId}`;
    groups.set(k, [...(groups.get(k) ?? []), m]);
  }
  for (const list of groups.values()) {
    const first = list[0];
    const page = doc.pages.find((p) => p.id === first.pageId);
    if (!page) continue;
    if (first.kind === 'element') {
      const el = page.elements.find((e): e is TextElement => e.id === first.targetId && e.type === 'text');
      if (!el) continue;
      const found = findAll(el.text, pattern, options.matchCase);
      const ranges = list.map((m) => found[m.occurrence]).filter((r): r is [number, number] => !!r);
      if (!ranges.length) continue;
      const next = replaceIn(el, ranges, replacement, options.matchCase);
      out.updated.push({ id: el.id, ...next });
      out.count += ranges.length;
    } else {
      const el = await convertBlock(page, first.targetId, author);
      if (!el) continue;
      const found = findAll(el.text, pattern, options.matchCase);
      // Mêmes occurrences que dans le bloc lu (même texte, styles en plus).
      const ranges = list.map((m) => found[Math.min(m.occurrence, found.length - 1)]).filter((r): r is [number, number] => !!r);
      const unique = [...new Map(ranges.map((r) => [r[0], r])).values()];
      if (!unique.length) continue;
      const next = replaceIn(el, unique, replacement, options.matchCase);
      setElementRich(el, next.text, next.runs);
      noteRevision(el, 'human', { author });
      out.added.push({ pageId: page.id, el });
      out.count += unique.length;
    }
  }
  return out;
}

async function convertBlock(page: PageModel, blockId: string, author: string): Promise<TextElement | null> {
  if (!page.source) return null;
  const text = await extractPageText(page.source.sourceId, page.source.index).catch(() => null);
  const block = text?.blocks.find((b) => b.id === blockId);
  if (!text || !block) return null;
  return textElementFromBlock(page, block, author, text);
}

function commitPlan(p: Plan, label: string): boolean {
  if (!p.count) return false;
  const author = authorName();
  return apply(label, (d) => {
    for (const { pageId, el } of p.added) findPage(d, pageId)?.elements.push(el as Draft<TextElement>);
    for (const u of p.updated) {
      for (const page of d.pages) {
        const el = page.elements.find((e) => e.id === u.id);
        if (el?.type !== 'text') continue;
        setElementRich(el as TextElement, u.text, u.runs);
        noteRevision(el as TextElement, 'human', { author });
      }
    }
  });
}

/** Remplace le résultat courant puis passe au suivant. */
export async function replaceCurrent(): Promise<void> {
  const { matches, current, replacement, replacing } = get();
  const m = matches[current];
  if (!m || replacing) return;
  set({ replacing: true });
  try {
    const p = await plan([m], replacement);
    if (!commitPlan(p, 'Remplacer')) {
      toast.warning('Remplacement impossible', 'Le texte a changé depuis la recherche : relancez-la.');
      return;
    }
    // La recherche relancée garde la position : le résultat suivant devient courant.
    await runSearch();
    const after = get().matches;
    if (after.length) goToMatch(Math.min(current, after.length - 1));
  } catch (err) {
    toast.error('Remplacement impossible', err instanceof Error ? err.message : String(err));
  } finally {
    set({ replacing: false });
  }
}

/** Remplace tous les résultats en une seule modification (annulable). */
export async function replaceAll(): Promise<void> {
  const { matches, replacement, replacing, query } = get();
  if (!matches.length || replacing) return;
  set({ replacing: true });
  const id = matches.length > 20 ? toast.loading('Remplacement en cours', `${matches.length} occurrences de « ${query.trim()} »`) : null;
  try {
    const p = await plan(matches, replacement);
    if (commitPlan(p, `Tout remplacer (${p.count})`)) {
      const pages = new Set([...p.added.map((a) => a.pageId), ...matches.filter((m) => m.kind === 'element').map((m) => m.pageId)]).size;
      const msg = `${p.count} occurrence${p.count > 1 ? 's' : ''} sur ${pages} page${pages > 1 ? 's' : ''} · Ctrl+Z pour annuler`;
      if (id) toast.update(id, { kind: 'success', title: 'Remplacement terminé', description: msg });
      else toast.success('Remplacement terminé', msg);
    } else if (id) toast.dismiss(id);
    await runSearch();
  } catch (err) {
    if (id) toast.dismiss(id);
    toast.error('Remplacement impossible', err instanceof Error ? err.message : String(err));
  } finally {
    set({ replacing: false });
  }
}
