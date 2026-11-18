import { describe, expect, it } from 'vitest';
import { diffTokens, longestIncreasing, mapPages, mergeBoxes } from '../src/diff/engine';
import type { Token } from '../src/diff/model';
import type { PageModel } from '../src/state/types';

const pg = (id: string, index: number | null, sourceId = 'src'): PageModel => ({
  id,
  source: index === null ? null : { sourceId, index },
  width: 100,
  height: 100,
  rotation: 0,
  crop: { top: 0, right: 0, bottom: 0, left: 0 },
  status: 'draft',
  label: null,
  elements: [],
});

describe('correspondance des pages', () => {
  it('détecte suppression, insertion et déplacement', () => {
    // Original : 0 1 2 3 — version raffinée : 3 0 [vierge] 1 (la page 2 est supprimée)
    const rows = mapPages([pg('a', 3), pg('b', 0), pg('c', null), pg('d', 1)], 'src', 4);
    const summary = rows.map((r) => `${r.kind}:${r.originalIndex ?? '-'}>${r.currentIndex ?? '-'}`);
    expect(summary).toContain('moved:3>0');
    expect(summary).toContain('kept:0>1');
    expect(summary).toContain('inserted:->2');
    expect(summary).toContain('kept:1>3');
    expect(summary).toContain('deleted:2>-');
    expect(rows.findIndex((r) => r.kind === 'deleted')).toBe(rows.findIndex((r) => r.originalIndex === 1) + 1);
  });

  it('calcule une plus longue sous-suite croissante', () => {
    expect([...longestIncreasing([3, 0, 1, 2])].sort()).toEqual([0, 1, 2]);
  });
});

const tok = (text: string, x: number, y = 0): Token => ({ text, rect: { x, y, w: 10, h: 10 }, origin: 'original' });

describe('diff de texte', () => {
  it('identifie ajouts, suppressions et décalages', () => {
    const before = [tok('Le', 0), tok('chat', 20), tok('dort', 40)];
    const after = [tok('Le', 0), tok('gros', 20), tok('chat', 40), tok('dort', 60)];
    const d = diffTokens(before, after);
    expect(d.addedText).toEqual(['gros']);
    expect(d.removedText).toEqual([]);
    expect(d.shifted.map(([b]) => b.text)).toEqual(['chat', 'dort']);
    expect(d.changes.map(({ before, after }) => ({ before, after }))).toEqual([{ before: '', after: 'gros' }]);
  });

  it('apparie une substitution', () => {
    const d = diffTokens([tok('bleu', 0)], [tok('rouge', 0)]);
    expect(d.changes.map(({ before, after }) => ({ before, after }))).toEqual([{ before: 'bleu', after: 'rouge' }]);
  });

  it('fusionne les boîtes voisines d’une même ligne', () => {
    const merged = mergeBoxes([
      { x: 0, y: 0, w: 10, h: 10 },
      { x: 12, y: 0, w: 10, h: 10 },
      { x: 0, y: 30, w: 10, h: 10 },
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toEqual({ x: 0, y: 0, w: 22, h: 10 });
  });
});
