import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { hasPressure, inkPaths, pressureOutlinePath, pressureWidth, simplifyPoints } from '../src/engine/ink';
import { createInk } from '../src/state/factories';

const stroke = (pressures?: number[]) => ({
  points: [
    [0, 0],
    [0.25, 0.2],
    [0.5, 0.5],
    [0.75, 0.7],
    [1, 1],
  ] as [number, number][],
  ...(pressures ? { pressures } : {}),
});

describe('encre au stylet (pression)', () => {
  it('élargit le trait avec la pression', () => {
    expect(pressureWidth(0, 2)).toBeCloseTo(0.6);
    expect(pressureWidth(0.5, 2)).toBeCloseTo(1.7);
    expect(pressureWidth(1, 2)).toBeCloseTo(2.8);
  });

  it('ne traite comme stylet que les pressions variables', () => {
    expect(hasPressure(stroke())).toBe(false);
    expect(hasPressure(stroke([0.5, 0.5, 0.5, 0.5, 0.5]))).toBe(false);
    expect(hasPressure(stroke([0.2, 0.4, 0.7, 0.9, 0.6]))).toBe(true);
  });

  it('produit un contour fermé, plus large là où l’on appuie', () => {
    const d = pressureOutlinePath(stroke([0.1, 0.3, 1, 0.3, 0.1]), 100, 100, 4);
    expect(d.startsWith('M')).toBe(true);
    expect(d.endsWith('Z')).toBe(true);
    expect((d.match(/A/g) ?? []).length).toBe(2);
    const { stroke: s, fill } = inkPaths([stroke(), stroke([0.1, 0.3, 1, 0.3, 0.1])], 100, 100, 4);
    expect(s).not.toBe('');
    expect(fill).not.toBe('');
  });

  it('conserve la pression lors de la simplification et dans l’élément', () => {
    const pts = Array.from({ length: 50 }, (_, i) => ({ x: i, y: Math.sin(i / 5) * 10, p: i / 50 }));
    const kept = simplifyPoints(pts, 0.2);
    expect(kept.every((q) => typeof q.p === 'number')).toBe(true);
    const ink = createInk([kept], 'Léa', { color: '#000000', width: 2 })!;
    expect(ink.strokes[0].pressures).toHaveLength(ink.strokes[0].points.length);
    // Boîte élargie pour le trait le plus épais (1,4 × la largeur de base).
    expect(ink.rect.x).toBeLessThanOrEqual(-1.4);
  });

  it('s’exporte en PDF (arcs SVG compris)', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 200]);
    const { fill } = inkPaths([stroke([0.1, 0.5, 0.9, 0.5, 0.1])], 150, 150, 3);
    page.drawSvgPath(fill, { x: 20, y: 180, borderWidth: 0 });
    const bytes = await doc.save();
    expect(bytes.length).toBeGreaterThan(500);
  });
});
