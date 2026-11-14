/**
 * Pages scannées : mots reconnus par l'OCR → fragments → lignes et blocs
 * modifiables (même regroupement que le texte natif).
 */
import { describe, expect, it } from 'vitest';
import { OCR_FONT, OCR_INDEX_BASE, estimateFontSize, pageTextFromOcr } from '../src/engine/ocrText';
import type { OcrWord } from '../src/export/ocr';

/** Mot reconnu : boîte posée sur une ligne de base, corps `size`. */
function word(text: string, x: number, baseline: number, size: number): OcrWord {
  const hasDesc = /[gjpqy]/.test(text);
  const hasAsc = /[A-Zbdfhklt0-9]/.test(text);
  const top = baseline - size * (hasAsc ? 0.72 : 0.52);
  const bottom = baseline + (hasDesc ? size * 0.21 : 0);
  return { text, x, y: top, w: text.length * size * 0.5, h: bottom - top, baseline, confidence: 90 };
}

describe('blocs issus de l’OCR', () => {
  it('estime le corps depuis la boîte et la ligne de base', () => {
    expect(estimateFontSize(word('Rapport', 10, 100, 12))).toBeCloseTo(12, 0);
    expect(estimateFontSize(word('page', 10, 100, 12))).toBeCloseTo(12, 0);
  });

  it('regroupe les mots en lignes puis en paragraphes, avec des indices réservés', () => {
    const words = [
      word('Rapport', 50, 100, 12),
      word('annuel', 100, 100, 12),
      word('Les', 50, 115, 12),
      word('résultats', 75, 115, 12),
      word('progressent', 135, 115, 12),
      word('Total', 400, 300, 12),
    ];
    const text = pageTextFromOcr(words);
    expect(text.fragments.every((f) => f.index >= OCR_INDEX_BASE && f.fontName === OCR_FONT)).toBe(true);
    expect(text.lines.map((l) => l.text)).toEqual(['Rapport annuel', 'Les résultats progressent', 'Total']);
    expect(text.blocks).toHaveLength(2);
    expect(text.blocks[0].rawText).toBe('Rapport annuel\nLes résultats progressent');
    expect(text.blocks[0].fontName).toBe(OCR_FONT);
    expect(text.charCount).toBe('Rapportannuel'.length + 'Lesrésultatsprogressent'.length + 'Total'.length);
  });
});
