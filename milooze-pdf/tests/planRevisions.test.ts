/**
 * Révisions d'un plan : appariement des pages, recalage automatique,
 * superposition et zones modifiées, contour en nuage.
 */
import { describe, expect, it } from 'vitest';
import { cloudPath, findOffset, inkOf, matchPages, overlayRevisions, pageSignature, type Raster } from '../src/diff/revisions';

/** Rendu synthétique d'un « plan » : cadre, cartouche, traits et blocs de texte. */
function plan(w: number, h: number, opts: { dx?: number; dy?: number; extra?: [number, number, number, number][]; skip?: number } = {}): Raster {
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  const dx = opts.dx ?? 0;
  const dy = opts.dy ?? 0;
  const fill = (x: number, y: number, rw: number, rh: number) => {
    for (let yy = y + dy; yy < y + dy + rh; yy++)
      for (let xx = x + dx; xx < x + dx + rw; xx++) {
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const p = (yy * w + xx) * 4;
        data[p] = data[p + 1] = data[p + 2] = 0;
      }
  };
  // Cadre et cartouche.
  fill(20, 20, w - 40, 2);
  fill(20, h - 22, w - 40, 2);
  fill(20, 20, 2, h - 40);
  fill(w - 22, 20, 2, h - 40);
  fill(w - 220, h - 90, 200, 2);
  fill(w - 220, h - 90, 2, 70);
  // Traits du dessin (irréguliers pour un recalage sans ambiguïté).
  for (let k = 0; k < 9; k++) {
    if (k === opts.skip) continue;
    fill(60 + k * 37, 80 + ((k * 53) % 140), 120 + ((k * 29) % 90), 2);
    fill(90 + ((k * 71) % 300), 60 + k * 21, 2, 60 + ((k * 17) % 80));
  }
  // « Texte » : petits blocs.
  for (let k = 0; k < 14; k++) fill(w - 210 + (k % 7) * 26, h - 80 + Math.floor(k / 7) * 22, 18, 7);
  for (const [x, y, rw, rh] of opts.extra ?? []) fill(x, y, rw, rh);
  return { width: w, height: h, data };
}

describe('appariement des pages', () => {
  const sig = (t: string) => pageSignature(t);
  it('suit le texte quand une page est insérée ou retirée', () => {
    const old = [sig('NC1 plan 1 vue de face cote 7718 bride'), sig('NC1 plan 2 nomenclature vis rondelle écrou'), sig('NC1 plan 3 détail soudure repère A')];
    const neu = [sig('NC1 plan 1 vue de face cote 7720 bride'), sig('NC1 plan 3 détail soudure repère A B')];
    expect(matchPages(old, neu)).toEqual([
      { old: 0, new: 0, similarity: expect.any(Number) },
      { old: 1, new: null, similarity: null },
      { old: 2, new: 1, similarity: expect.any(Number) },
    ]);
  });
  it('apparie par position sans texte exploitable', () => {
    expect(matchPages([null, null], [new Set(), null, null])).toEqual([
      { old: 0, new: 0, similarity: null },
      { old: 1, new: 1, similarity: null },
      { old: null, new: 2, similarity: null },
    ]);
  });
  it('ignore les accents et la casse', () => {
    expect([...pageSignature('Écrou M16 — Révision B')]).toEqual(['ecrou', 'm16', 'revision', 'b']);
  });
});

describe('recalage et superposition', () => {
  const W = 640;
  const H = 452;
  it('retrouve le décalage d’une révision re-tracée', () => {
    const a = plan(W, H);
    const b = plan(W, H, { dx: 7, dy: -4 });
    expect(findOffset({ ink: inkOf(a), w: W, h: H }, { ink: inkOf(b), w: W, h: H })).toEqual({ dx: 7, dy: -4 });
  });
  it('garde (0, 0) quand les plans sont déjà calés', () => {
    const a = plan(W, H);
    const b = plan(W, H, { extra: [[300, 300, 40, 10]] });
    expect(findOffset({ ink: inkOf(a), w: W, h: H }, { ink: inkOf(b), w: W, h: H })).toEqual({ dx: 0, dy: 0 });
  });
  it('ne signale rien entre deux rendus identiques', () => {
    const res = overlayRevisions(plan(W, H), plan(W, H));
    expect(res.zones).toEqual([]);
    expect(res.changedRatio).toBe(0);
    // Inchangé : gris (ni rouge ni vert).
    const p = (21 * W + 100) * 4;
    expect(res.pixels[p]).toBe(res.pixels[p + 1]);
  });
  it('localise ajouts et suppressions, recalage compris', () => {
    const a = plan(W, H, { extra: [[100, 330, 60, 12]] });
    const b = plan(W, H, { dx: 5, dy: 3, skip: 4, extra: [[400, 250, 50, 30]] });
    const offset = findOffset({ ink: inkOf(a), w: W, h: H }, { ink: inkOf(b), w: W, h: H });
    expect(offset).toEqual({ dx: 5, dy: 3 });
    const res = overlayRevisions(a, b, offset);
    const kinds = res.zones.map((z) => z.kind).sort();
    // Bloc retiré + les deux traits supprimés (k = 4), bloc ajouté.
    expect(kinds).toEqual(['added', 'removed', 'removed', 'removed']);
    const added = res.zones.find((z) => z.kind === 'added')!;
    // Le bloc ajouté, tracé décalé de (5, 3) dans la nouvelle révision, revient en (400, 250).
    expect(added.x).toBeLessThanOrEqual(400);
    expect(added.x + added.w).toBeGreaterThanOrEqual(450);
    expect(added.y).toBeLessThanOrEqual(250);
    expect(added.y + added.h).toBeGreaterThanOrEqual(280);
    expect(added.w).toBeLessThan(70);
    // Pixel du bloc ajouté : vert ; pixel du bloc retiré : rouge.
    const at = (x: number, y: number) => [...res.pixels.slice((y * W + x) * 4, (y * W + x) * 4 + 3)];
    const [r1, g1] = at(410, 260);
    expect(g1).toBeGreaterThan(r1);
    const [r2, g2] = at(120, 335);
    expect(r2).toBeGreaterThan(g2);
  });
});

describe('nuage de révision', () => {
  it('reste inscrit dans son rectangle', () => {
    const rect = { x: 100, y: 50, w: 80, h: 40 };
    const d = cloudPath(rect);
    expect(d.startsWith('M')).toBe(true);
    expect(d.endsWith('Z')).toBe(true);
    const nums = d.match(/-?\d+(\.\d+)?/g)!.map(Number);
    const xs = nums.filter((_, i) => i % 2 === 0);
    const ys = nums.filter((_, i) => i % 2 === 1);
    // Points de contrôle compris : le tracé réel est à l'intérieur de leur enveloppe.
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(rect.x - 3);
    expect(Math.max(...xs)).toBeLessThanOrEqual(rect.x + rect.w + 3);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(rect.y - 3);
    expect(Math.max(...ys)).toBeLessThanOrEqual(rect.y + rect.h + 3);
    expect((d.match(/C/g) ?? []).length).toBeGreaterThan(8);
  });
});

describe('zones et mots modifiés', () => {
  it('entoure la cote entière et réunit les zones qui se chevauchent', async () => {
    const { mergeTextChanges } = await import('../src/diff/revisions');
    const zones = [
      { x: 120, y: 50, w: 10, h: 8, kind: 'modified' as const, added: 5, removed: 5 },
      { x: 300, y: 300, w: 20, h: 20, kind: 'added' as const, added: 40, removed: 0 },
    ];
    // « 7718 » → « 7720 » : la zone ne couvrait que « 18 ».
    const out = mergeTextChanges(zones, [
      { rects: [{ x: 100, y: 50, w: 30, h: 8 }, { x: 101, y: 50, w: 30, h: 8 }], kind: 'modified' },
      // Mot modifié sans différence de dessin détectée : nouvelle zone.
      { rects: [{ x: 500, y: 40, w: 20, h: 8 }], kind: 'removed' },
    ]);
    expect(out).toHaveLength(3);
    expect(out[0]).toMatchObject({ x: 98, y: 48, w: 35, h: 12, kind: 'modified' });
    expect(out[1]).toMatchObject({ x: 498, kind: 'removed' });
    expect(out[2]).toMatchObject({ x: 300, kind: 'added' });
  });
});
