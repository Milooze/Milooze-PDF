/**
 * Texte riche d'un élément : segments de style (couleur, graisse, italique,
 * famille, corps relatif, approche) posés sur le texte brut, qui reste la référence
 * (édition, révisions, IA, export structuré).
 *
 * Les segments suivent les modifications du texte : les caractères conservés
 * gardent leur style, les caractères saisis prennent celui du caractère qui
 * les précède (comme dans un traitement de texte).
 */
import { diffChars } from 'diff';
import type { TextRun, TextStyle } from '@/state/types';

/** Attributs d'un segment (sans sa longueur). */
export type RunAttrs = Omit<TextRun, 'length'>;

export const ATTR_KEYS = ['color', 'fontWeight', 'italic', 'fontFamily', 'fontScale', 'letterSpacing', 'rise'] as const;

export interface StyledSegment {
  start: number;
  end: number;
  text: string;
  style: TextStyle;
  attrs: RunAttrs;
}

function sameAttrs(a: RunAttrs, b: RunAttrs): boolean {
  return ATTR_KEYS.every((k) => (a[k] ?? undefined) === (b[k] ?? undefined));
}

function attrsOf(r: TextRun | RunAttrs): RunAttrs {
  const out: RunAttrs = {};
  for (const k of ATTR_KEYS) if (r[k] !== undefined) (out as Record<string, unknown>)[k] = r[k];
  return out;
}

/** Style complet d'un segment : style de base + surcharges. */
export function resolveRunStyle(base: TextStyle, attrs: RunAttrs): TextStyle {
  return {
    ...base,
    ...(attrs.color !== undefined ? { color: attrs.color } : {}),
    ...(attrs.fontWeight !== undefined ? { fontWeight: attrs.fontWeight } : {}),
    ...(attrs.italic !== undefined ? { italic: attrs.italic } : {}),
    ...(attrs.fontFamily !== undefined ? { fontFamily: attrs.fontFamily } : {}),
    ...(attrs.fontScale !== undefined ? { fontSize: Math.round(base.fontSize * attrs.fontScale * 1000) / 1000 } : {}),
    ...(attrs.letterSpacing !== undefined ? { letterSpacing: attrs.letterSpacing } : {}),
  };
}

/**
 * Segments couvrant exactement le texte (un seul segment au style de base
 * sans `runs`). Des segments incohérents (longueurs) sont recalés sur le texte.
 */
export function styledSegments(text: string, base: TextStyle, runs?: TextRun[] | null): StyledSegment[] {
  if (!runs?.length) return [{ start: 0, end: text.length, text, style: base, attrs: {} }];
  const out: StyledSegment[] = [];
  let at = 0;
  for (const r of runs) {
    if (at >= text.length) break;
    const end = Math.min(text.length, at + Math.max(0, r.length));
    if (end > at) {
      const attrs = attrsOf(r);
      out.push({ start: at, end, text: text.slice(at, end), style: resolveRunStyle(base, attrs), attrs });
    }
    at = end;
  }
  if (at < text.length) {
    const attrs = out.length ? out[out.length - 1].attrs : {};
    out.push({ start: at, end: text.length, text: text.slice(at), style: resolveRunStyle(base, attrs), attrs });
  }
  return out;
}

/** Fusionne les segments contigus identiques ; `undefined` si tout est au style de base. */
export function normalizeRuns(runs: TextRun[] | undefined | null): TextRun[] | undefined {
  if (!runs?.length) return undefined;
  const out: TextRun[] = [];
  for (const r of runs) {
    if (r.length <= 0) continue;
    const attrs = attrsOf(r);
    if (attrs.fontScale !== undefined && Math.abs(attrs.fontScale - 1) < 0.005) delete attrs.fontScale;
    const last = out[out.length - 1];
    if (last && sameAttrs(attrsOf(last), attrs)) last.length += r.length;
    else out.push({ length: r.length, ...attrs });
  }
  if (out.every((r) => Object.keys(attrsOf(r)).length === 0)) return undefined;
  return out;
}

/** Attributs de chaque caractère (index → attributs). */
export function perChar(text: string, runs: TextRun[]): RunAttrs[] {
  const out: RunAttrs[] = new Array(text.length);
  let at = 0;
  for (const r of runs) {
    const attrs = attrsOf(r);
    for (let i = 0; i < r.length && at < text.length; i++) out[at++] = attrs;
  }
  const last = out[at - 1] ?? {};
  while (at < text.length) out[at++] = last;
  return out;
}

/** Segments depuis les attributs de chaque caractère (contigus identiques fusionnés). */
export function fromPerChar(chars: RunAttrs[]): TextRun[] {
  const runs: TextRun[] = [];
  for (const a of chars) {
    const last = runs[runs.length - 1];
    if (last && sameAttrs(attrsOf(last), a)) last.length++;
    else runs.push({ length: 1, ...a });
  }
  return runs;
}

const isBlank = (ch: string) => /\s/.test(ch);

/**
 * Reporte les segments de `oldText` sur `newText` : caractères conservés à
 * l'identique, insertions au style du caractère précédent (ou suivant en
 * début de texte), suppressions retirées.
 *
 * Un blanc peut porter une approche qui lui est propre (largeur exacte d'un
 * espace du PDF) : une insertion qui le suit hérite du dernier caractère
 * visible, pas de cette approche.
 */
export function remapRuns(oldText: string, newText: string, runs: TextRun[] | undefined | null): TextRun[] | undefined {
  if (!runs?.length) return undefined;
  if (oldText === newText) return normalizeRuns(runs);
  const old = perChar(oldText, runs);
  const next: RunAttrs[] = [];
  let oi = 0;
  const pendingInsert: number[] = [];
  /** Style hérité par une insertion après `next[k]`. */
  const inherited = (): RunAttrs | undefined => {
    for (let k = next.length - 1; k >= 0; k--) {
      if (!isBlank(newText[k])) return next[k];
    }
    return next.length ? next[next.length - 1] : undefined;
  };
  for (const part of diffChars(oldText, newText)) {
    const n = part.value.length;
    if (part.removed) {
      oi += n;
      continue;
    }
    if (part.added) {
      // Style du caractère visible conservé qui précède ; à défaut, du suivant.
      const prev = inherited();
      for (let i = 0; i < n; i++) {
        if (prev) next.push(prev);
        else {
          pendingInsert.push(next.length);
          next.push({});
        }
      }
      continue;
    }
    for (let i = 0; i < n; i++) next.push(old[oi++] ?? {});
  }
  if (pendingInsert.length) {
    const pending = new Set(pendingInsert);
    const firstKept = next.find((_, i) => !pending.has(i) && !isBlank(newText[i])) ?? next.find((_, i) => !pending.has(i)) ?? old[0] ?? {};
    for (const i of pendingInsert) next[i] = firstKept;
  }
  return normalizeRuns(fromPerChar(next));
}

/** Retire un attribut de tous les segments (appliqué au bloc entier). */
export function clearRunAttr(runs: TextRun[] | undefined, key: keyof RunAttrs): TextRun[] | undefined {
  if (!runs?.length) return undefined;
  return normalizeRuns(
    runs.map((r) => {
      const { [key]: _drop, ...rest } = r;
      void _drop;
      return rest as TextRun;
    }),
  );
}

/** Styles distincts utilisés par un texte riche (chargement des polices). */
export function runStyles(base: TextStyle, runs?: TextRun[] | null): TextStyle[] {
  const seen = new Map<string, TextStyle>();
  seen.set(`${base.fontFamily}|${base.fontWeight}|${base.italic}`, base);
  for (const r of runs ?? []) {
    const s = resolveRunStyle(base, attrsOf(r));
    seen.set(`${s.fontFamily}|${s.fontWeight}|${s.italic}`, s);
  }
  return [...seen.values()];
}

/** Copie simple (sortie d'un brouillon Immer, révisions). */
export function cloneRuns(runs: TextRun[] | undefined | null): TextRun[] | undefined {
  return runs?.length ? runs.map((r) => ({ ...r })) : undefined;
}

/**
 * Segments d'une partie [start, end) du texte, en attributs relatifs au même
 * style de base (copie d'une sélection).
 */
export function sliceRuns(text: string, runs: TextRun[] | undefined | null, start: number, end: number): TextRun[] | undefined {
  if (!runs?.length) return undefined;
  const chars = perChar(text, runs).slice(Math.max(0, start), Math.min(text.length, end));
  return normalizeRuns(fromPerChar(chars));
}

/** Attributs relatifs à `base` d'un style absolu (couleur, graisse, italique, famille, corps, approche). */
export function attrsFromStyle(base: TextStyle, style: TextStyle, extra: Pick<RunAttrs, 'rise'> = {}): RunAttrs {
  const out: RunAttrs = {};
  if (style.color !== base.color) out.color = style.color;
  if (style.fontWeight !== base.fontWeight) out.fontWeight = style.fontWeight;
  if (style.italic !== base.italic) out.italic = style.italic;
  if (style.fontFamily !== base.fontFamily) out.fontFamily = style.fontFamily;
  const scale = Math.round((style.fontSize / base.fontSize) * 1000) / 1000;
  if (Math.abs(scale - 1) >= 0.005) out.fontScale = scale;
  if (Math.abs(style.letterSpacing - base.letterSpacing) >= 0.0005) out.letterSpacing = style.letterSpacing;
  if (extra.rise) out.rise = extra.rise;
  return out;
}

/**
 * Insère `insert` (texte et segments relatifs à `insertBase`) dans `text` à la
 * place de [start, end) : les caractères conservés gardent leur style, les
 * caractères insérés sont ré-exprimés par rapport au style de base de la
 * destination (sans segments : style du caractère visible qui précède).
 */
export function spliceRich(
  text: string,
  runs: TextRun[] | undefined | null,
  base: TextStyle,
  start: number,
  end: number,
  insert: { text: string; runs?: TextRun[] | null; base?: TextStyle },
): { text: string; runs: TextRun[] | undefined } {
  const a = Math.max(0, Math.min(start, end));
  const b = Math.min(text.length, Math.max(start, end));
  const old = runs?.length ? perChar(text, runs) : new Array<RunAttrs>(text.length).fill({});
  const before = old.slice(0, a);
  const after = old.slice(b);
  let inserted: RunAttrs[];
  if (insert.runs?.length && insert.base) {
    const src = insert.base;
    inserted = perChar(insert.text, insert.runs).map((attrs) => {
      const abs = resolveRunStyle(src, attrs);
      return attrsFromStyle(base, abs, { rise: attrs.rise });
    });
  } else {
    // Remplacement d'une plage : style de son premier caractère visible (comme
    // un traitement de texte). Insertion : style du dernier caractère visible
    // qui précède, sinon du premier qui suit.
    let inherit: RunAttrs | undefined;
    for (let k = a; k < b; k++) {
      if (!/\s/.test(text[k])) {
        inherit = old[k];
        break;
      }
    }
    for (let k = before.length - 1; !inherit && k >= 0; k--) {
      if (!/\s/.test(text[k])) {
        inherit = before[k];
        break;
      }
    }
    if (!inherit) inherit = before[before.length - 1] ?? after.find((_, i) => !/\s/.test(text[b + i])) ?? after[0] ?? {};
    inserted = new Array<RunAttrs>(insert.text.length).fill(inherit);
  }
  const next = [...before, ...inserted, ...after];
  return { text: text.slice(0, a) + insert.text + text.slice(b), runs: normalizeRuns(fromPerChar(next)) };
}
