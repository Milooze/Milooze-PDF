import { PDFDocument, degrees } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import {
  baseToFinalPoint,
  cropBoxInUserSpace,
  displayDownToUser,
  finalSize,
  finalToBasePoint,
  normalizeRotation,
} from '../src/engine/geometry';
import type { PageModel, Rotation } from '../src/state/types';

// pdf.js (build « legacy » pour Node) sert d'oracle pour la convention d'affichage.
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

async function pdfjsPage(rotate: Rotation, box: [number, number, number, number]) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([box[2] + 50, box[3] + 50]);
  page.setMediaBox(box[0], box[1], box[2] - box[0], box[3] - box[1]);
  page.setRotation(degrees(rotate));
  const bytes = await doc.save();
  const loaded = await pdfjs.getDocument({ data: bytes, isEvalSupported: false } as never).promise;
  return loaded.getPage(1);
}

describe('espace affiché ↔ espace utilisateur', () => {
  for (const rotate of [0, 90, 180, 270] as Rotation[]) {
    it(`concorde avec pdf.js pour /Rotate ${rotate}`, async () => {
      const box: [number, number, number, number] = [20, 30, 420, 630];
      const page = await pdfjsPage(rotate, box);
      const vp = page.getViewport({ scale: 1 });
      for (const [x, y] of [
        [0, 0],
        [10, 25],
        [vp.width - 5, vp.height - 7],
        [vp.width / 2, vp.height / 3],
      ]) {
        const [ux, uy] = vp.convertToPdfPoint(x, y);
        const ours = displayDownToUser({ x, y }, rotate, box);
        expect(ours.x).toBeCloseTo(ux, 6);
        expect(ours.y).toBeCloseTo(uy, 6);
      }
    });
  }
});

const page = (rotation: Rotation, crop = { top: 0, right: 0, bottom: 0, left: 0 }): Pick<PageModel, 'width' | 'height' | 'rotation' | 'crop'> => ({
  width: 600,
  height: 800,
  rotation,
  crop,
});

describe('espace de base ↔ espace final', () => {
  it('fait l’aller-retour pour toutes les rotations, avec recadrage', () => {
    const crop = { top: 40, right: 15, bottom: 60, left: 25 };
    for (const r of [0, 90, 180, 270] as Rotation[]) {
      const p = page(r, crop);
      for (const pt of [
        { x: 25, y: 40 },
        { x: 300, y: 500 },
        { x: 585, y: 740 },
      ]) {
        const back = finalToBasePoint(baseToFinalPoint(pt, p), p);
        expect(back.x).toBeCloseTo(pt.x, 9);
        expect(back.y).toBeCloseTo(pt.y, 9);
      }
    }
  });

  it('applique la rotation horaire attendue', () => {
    const p = page(90);
    expect(finalSize(p)).toEqual({ w: 800, h: 600 });
    // Le coin haut-gauche de la page passe en haut à droite.
    expect(baseToFinalPoint({ x: 0, y: 0 }, p)).toEqual({ x: 800, y: 0 });
    expect(baseToFinalPoint({ x: 0, y: 800 }, page(270))).toEqual({ x: 800, y: 600 });
  });

  it('calcule la CropBox dans l’espace utilisateur', () => {
    const box: [number, number, number, number] = [0, 0, 600, 800];
    expect(cropBoxInUserSpace({ width: 600, height: 800, crop: { top: 40, right: 15, bottom: 60, left: 25 } }, 0, box)).toEqual([25, 60, 585, 760]);
    // Page source tournée à 90° (sens horaire) : l'espace de base fait 800 × 600 et
    // son bord supérieur correspond au bord gauche (x0) de l'espace utilisateur.
    const rotated = cropBoxInUserSpace({ width: 800, height: 600, crop: { top: 10, right: 0, bottom: 0, left: 0 } }, 90, box);
    expect(rotated).toEqual([10, 0, 600, 800]);
  });

  it('normalise les rotations', () => {
    expect(normalizeRotation(-90)).toBe(270);
    expect(normalizeRotation(450)).toBe(90);
    expect(normalizeRotation(360)).toBe(0);
  });
});
