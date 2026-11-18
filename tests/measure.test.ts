/**
 * Mesures sur plan : échelles, étalonnage, formats français, géométrie.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SCALE,
  MM_PER_PT,
  formatArea,
  formatLength,
  labelPlacement,
  measureFrame,
  measureLabel,
  measurePoints,
  polygonArea,
  scaleFromCalibration,
  scaleFromRatio,
  snapAngle,
} from '../src/engine/measure';

const nbsp = (s: string) => s.replace(/[  ]/g, ' ');

describe('mesures', () => {
  it('mesure aux dimensions du papier par défaut (1:1)', () => {
    // 72 pt = 1 pouce = 25,4 mm.
    expect(nbsp(formatLength(72))).toBe('25 mm');
    expect(nbsp(formatLength(14.17))).toBe('5 mm');
    expect(DEFAULT_SCALE.mmPerPt).toBeCloseTo(MM_PER_PT, 10);
  });

  it('applique l’échelle du plan et l’unité choisie', () => {
    const s = scaleFromRatio(50, 'm');
    expect(s.label).toBe('1:50');
    // 100 mm sur le papier à 1:50 = 5 m.
    expect(nbsp(formatLength(100 / MM_PER_PT, s))).toBe('5 m');
    expect(nbsp(formatLength(100 / MM_PER_PT, scaleFromRatio(50, 'cm')))).toBe('500 cm');
  });

  it('s’étalonne sur une cote connue', () => {
    // Segment de 154 pt qui vaut 7718 mm sur le plan.
    const s = scaleFromCalibration(154, 7718, 'mm')!;
    expect(nbsp(formatLength(154, s))).toBe('7 718 mm');
    expect(nbsp(formatLength(77, s))).toBe('3 859 mm');
    expect(s.label).toMatch(/^Étalonnée \(≈ 1:142\)$/);
    expect(scaleFromCalibration(0, 10, 'mm')).toBeNull();
  });

  it('calcule les surfaces et choisit l’unité carrée', () => {
    const square = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }];
    expect(polygonArea(square)).toBe(5000);
    const s = scaleFromRatio(100, 'm');
    // 100 × 50 pt à 1:100 : 3,528 m × 1,764 m.
    expect(nbsp(formatArea(5000, s))).toBe('6,22 m²');
    expect(nbsp(formatArea(5000))).toBe('622 mm²');
    expect(nbsp(formatArea(500000))).toBe('622,3 cm²');
  });

  it('normalise une mesure horizontale dans un cadre non nul', () => {
    const { rect, points } = measureFrame([{ x: 10, y: 20 }, { x: 110, y: 20 }]);
    expect(rect.h).toBe(1);
    const el = { kind: 'distance' as const, rect, points };
    expect(measurePoints(el)).toEqual([{ x: 10, y: 20 }, { x: 110, y: 20 }]);
    expect(nbsp(measureLabel(el, scaleFromRatio(10, 'mm')))).toBe('353 mm');
  });

  it('contraint l’angle et garde l’étiquette lisible', () => {
    const b = snapAngle({ x: 0, y: 0 }, { x: 100, y: 8 });
    expect(b.y).toBeCloseTo(0, 6);
    // Segment tracé de droite à gauche : texte non retourné.
    expect(labelPlacement({ x: 100, y: 0 }, { x: 0, y: 0 }, 3).angle).toBeCloseTo(0, 6);
    expect(labelPlacement({ x: 0, y: 0 }, { x: 100, y: 0 }, 3).y).toBeCloseTo(-3, 6);
  });
});
