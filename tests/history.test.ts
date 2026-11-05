import { describe, expect, it } from 'vitest';
import { commit, createHistory, jumpTo, redo, sealHistory, undo } from '../src/state/history';

describe('historique immuable', () => {
  it('annule et rétablit dans l’ordre', () => {
    let h = createHistory({ n: 0 });
    h = commit(h, { n: 1 }, 'un', undefined, 0);
    h = commit(h, { n: 2 }, 'deux', undefined, 10);
    expect(h.present.n).toBe(2);
    h = undo(h)!;
    expect(h.present.n).toBe(1);
    expect(h.future[0].label).toBe('deux');
    h = redo(h)!;
    expect(h.present.n).toBe(2);
    expect(undo(undo(undo(h)!)!)).toBeNull();
  });

  it('fusionne les commandes de même clé rapprochées', () => {
    let h = createHistory({ x: 0 });
    h = commit(h, { x: 1 }, 'Déplacer', 'drag', 0);
    h = commit(h, { x: 2 }, 'Déplacer', 'drag', 100);
    h = commit(h, { x: 3 }, 'Déplacer', 'drag', 200);
    expect(h.past).toHaveLength(1);
    expect(undo(h)!.present.x).toBe(0);
  });

  it('ne fusionne plus après scellement ou délai', () => {
    let h = createHistory({ x: 0 });
    h = commit(h, { x: 1 }, 'a', 'k', 0);
    h = sealHistory(h);
    h = commit(h, { x: 2 }, 'a', 'k', 10);
    h = commit(h, { x: 3 }, 'a', 'k', 10_000);
    expect(h.past).toHaveLength(3);
  });

  it('vide la pile future après une nouvelle commande', () => {
    let h = createHistory(0);
    h = commit(h, 1, 'a');
    h = undo(h)!;
    h = commit(h, 5, 'b');
    expect(h.future).toHaveLength(0);
    expect(redo(h)).toBeNull();
  });

  it('saute à une position absolue', () => {
    let h = createHistory(0);
    for (let i = 1; i <= 5; i++) h = commit(h, i, `c${i}`, undefined, i * 10_000);
    expect(jumpTo(h, 2).present).toBe(2);
    expect(jumpTo(jumpTo(h, 0), 4).present).toBe(4);
  });

  it('ignore une commande sans effet', () => {
    const h = createHistory({ a: 1 });
    expect(commit(h, h.present, 'rien')).toBe(h);
  });
});
