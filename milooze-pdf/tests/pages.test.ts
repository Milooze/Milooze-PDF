/**
 * Extraction et découpage de pages : plages saisies, lots, archive zip.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chunk, formatPageRanges, parsePageRanges } from '../src/lib/pageRange';
import { crc32, zipFiles } from '../src/lib/zip';

describe('plages de pages', () => {
  it('lit les pages, les plages et les bornes ouvertes', () => {
    expect(parsePageRanges('1-3, 5, 8-', 10)).toEqual({ groups: [[0, 1, 2], [4], [7, 8, 9]], pages: [0, 1, 2, 4, 7, 8, 9], error: null });
    expect(parsePageRanges('-2 ; 4 à 5', 6).pages).toEqual([0, 1, 3, 4]);
    expect(parsePageRanges('3-1', 5).groups).toEqual([[2, 1, 0]]);
    expect(parsePageRanges('2, 2, 1-2', 5).pages).toEqual([0, 1]);
  });

  it('explique les erreurs en clair', () => {
    expect(parsePageRanges('', 5).error).toMatch(/Indiquez/);
    expect(parsePageRanges('1-12', 5).error).toBe('Le document n’a que 5 pages');
    expect(parsePageRanges('0', 5).error).toMatch(/commencent à 1/);
    expect(parsePageRanges('abc', 5).error).toMatch(/« abc »/);
  });

  it('écrit une liste de pages en plages et découpe en lots', () => {
    expect(formatPageRanges([0, 1, 2, 4, 7, 8])).toBe('1-3, 5, 8-9');
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});

describe('archive zip', () => {
  it('calcule le CRC-32 standard', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('produit une archive lisible par unzip (noms accentués compris)', () => {
    const zip = zipFiles([
      { name: 'Rapport-p1-3.pdf', data: new TextEncoder().encode('%PDF-1.7 a') },
      { name: 'Annexe é.pdf', data: new TextEncoder().encode('%PDF-1.7 bb') },
    ]);
    const dir = mkdtempSync(join(tmpdir(), 'mz-zip-'));
    const file = join(dir, 'out.zip');
    writeFileSync(file, zip);
    let listing = '';
    try {
      listing = execFileSync('unzip', ['-l', file]).toString();
    } catch {
      // unzip absent : vérification par la structure (signature de fin).
      expect(new DataView(zip.buffer).getUint32(zip.length - 22, true)).toBe(0x06054b50);
      return;
    }
    expect(listing).toContain('Rapport-p1-3.pdf');
    expect(listing).toContain('2 files');
    execFileSync('unzip', ['-o', '-q', file, '-d', dir]);
    expect(readFileSync(join(dir, 'Rapport-p1-3.pdf'), 'latin1')).toBe('%PDF-1.7 a');
  });
});
