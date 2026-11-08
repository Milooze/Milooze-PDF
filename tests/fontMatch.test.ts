import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { candidateWidth, matchByMetrics, type Candidate } from '../src/engine/fontMatch';
import { createHbFont } from '../src/engine/typo/harfbuzz';

const FONTS = {
  arimo: 'node_modules/@expo-google-fonts/arimo/400Regular/Arimo_400Regular.ttf',
  inter: 'node_modules/@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf',
  carlito: 'node_modules/@expo-google-fonts/carlito/400Regular/Carlito_400Regular.ttf',
  lato: 'node_modules/@expo-google-fonts/lato/400Regular/Lato_400Regular.ttf',
} as const;

let candidates: Candidate[];

beforeAll(async () => {
  candidates = await Promise.all(
    (Object.keys(FONTS) as (keyof typeof FONTS)[]).map(async (family) => ({
      family,
      weight: 400 as const,
      italic: false,
      hb: await createHbFont(`match-${family}`, new Uint8Array(readFileSync(FONTS[family]))),
    })),
  );
});

const LINES = ['Rapport trimestriel de l’équipe financière', 'Les résultats dépassent les objectifs fixés en début d’année.'];

describe('reconnaissance typographique par les métriques', () => {
  it('retrouve la famille dont les largeurs correspondent', () => {
    for (const target of candidates) {
      const samples = LINES.map((text) => ({ text, width: candidateWidth(target.hb, text, 11) }));
      const m = matchByMetrics(samples, 11, candidates)!;
      expect(m.family).toBe(target.family);
      expect(m.error).toBeLessThan(0.001);
      expect(m.letterSpacing).toBe(0);
    }
  });

  it('tient compte du corps propre à chaque ligne (bloc à corps mêlés)', () => {
    // Encadré « 02 » : lignes à 6,2 pt puis à 5,6 pt, police Helvetica (≈ Arimo).
    const arimo = candidates.find((c) => c.family === 'arimo')!;
    const samples = [
      { text: '8 x M16x70/75 8.8-A2F', size: 6.2 },
      { text: '8 x M16x75 in 8.8', size: 6.2 },
      { text: 'Mat. List pos. 13 + 15 (p.1292 + p.1293)', size: 5.6 },
      { text: 'Std: DIN EN 24014 - ISO 4032 - EN ISO 7089', size: 5.6 },
    ].map((l) => ({ ...l, width: candidateWidth(arimo.hb, l.text, l.size) }));
    const avg = samples.reduce((n, l) => n + l.size, 0) / samples.length;
    const m = matchByMetrics(samples, avg, candidates)!;
    expect(m.family).toBe('arimo');
    expect(m.error).toBeLessThan(0.001);
    expect(m.letterSpacing).toBe(0);
  });

  it('privilégie la famille reconnue par son nom si elle reste proche', () => {
    const arimo = candidates.find((c) => c.family === 'arimo')!;
    const samples = LINES.map((text) => ({ text, width: candidateWidth(arimo.hb, text, 11) * 1.01 }));
    expect(matchByMetrics(samples, 11, candidates, 'arimo')!.family).toBe('arimo');
  });

  it('compense un écart systématique par une approche', () => {
    const carlito = candidates.find((c) => c.family === 'carlito')!;
    const only = [carlito];
    const samples = LINES.map((text) => ({ text, width: candidateWidth(carlito.hb, text, 11) + [...text].length * 0.4 }));
    const m = matchByMetrics(samples, 11, only)!;
    expect(m.letterSpacing).toBeCloseTo(0.4, 1);
  });

  it('ignore les lignes trop courtes pour être discriminantes', () => {
    expect(matchByMetrics([{ text: 'a b', width: 10 }], 11, candidates)).toBeNull();
  });
});
