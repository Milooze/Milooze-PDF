/**
 * Historique immuable (pile de mémentos). Chaque commande produit un nouvel
 * état via Immer — le partage structurel rend les instantanés peu coûteux.
 * Les commandes successives portant la même clé de fusion (glisser, saisie,
 * curseur) sont regroupées en une seule entrée.
 */

export interface HistoryEntry<T> {
  label: string;
  /** État AVANT la commande `label` (pile passée) ou APRÈS (pile future). */
  state: T;
  at: number;
  key?: string;
}

export interface History<T> {
  past: HistoryEntry<T>[];
  present: T;
  future: HistoryEntry<T>[];
}

export const HISTORY_LIMIT = 250;
export const COALESCE_WINDOW_MS = 1500;

export function createHistory<T>(present: T): History<T> {
  return { past: [], present, future: [] };
}

export function commit<T>(
  h: History<T>,
  next: T,
  label: string,
  key?: string,
  now: number = Date.now(),
): History<T> {
  if (next === h.present) return h;
  const last = h.past[h.past.length - 1];
  if (key && last && last.key === key && now - last.at < COALESCE_WINDOW_MS && h.future.length === 0) {
    return {
      past: [...h.past.slice(0, -1), { ...last, at: now }],
      present: next,
      future: [],
    };
  }
  const past = [...h.past, { label, state: h.present, at: now, key }];
  return {
    past: past.length > HISTORY_LIMIT ? past.slice(past.length - HISTORY_LIMIT) : past,
    present: next,
    future: [],
  };
}

export function undo<T>(h: History<T>, now: number = Date.now()): History<T> | null {
  const last = h.past[h.past.length - 1];
  if (!last) return null;
  return {
    past: h.past.slice(0, -1),
    present: last.state,
    future: [{ label: last.label, state: h.present, at: now }, ...h.future],
  };
}

export function redo<T>(h: History<T>, now: number = Date.now()): History<T> | null {
  const next = h.future[0];
  if (!next) return null;
  return {
    past: [...h.past, { label: next.label, state: h.present, at: now }],
    present: next.state,
    future: h.future.slice(1),
  };
}

/** Rompt la fusion en cours : la prochaine commande créera une nouvelle entrée. */
export function sealHistory<T>(h: History<T>): History<T> {
  const last = h.past[h.past.length - 1];
  if (!last?.key) return h;
  return { ...h, past: [...h.past.slice(0, -1), { ...last, key: undefined }] };
}

/**
 * Se déplace à une position absolue : `index` = nombre de commandes appliquées
 * (0 = état initial, past.length + future.length = toutes).
 */
export function jumpTo<T>(h: History<T>, index: number): History<T> {
  let cur = h;
  const target = Math.max(0, Math.min(index, h.past.length + h.future.length));
  while (cur.past.length > target) cur = undo(cur)!;
  while (cur.past.length < target) cur = redo(cur)!;
  return cur;
}
