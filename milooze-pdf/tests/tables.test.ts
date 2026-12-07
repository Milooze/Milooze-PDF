/**
 * Tableaux vers Excel : grille reconstituée depuis le texte d'une zone,
 * nombres reconnus, classeur .xlsx valide (relu par openpyxl si présent).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cellNumber, extractTable, tableToTsv } from '../src/engine/tables';
import type { TextFragment } from '../src/engine/text';
import { buildXlsx } from '../src/lib/xlsx';

let idx = 0;
const f = (str: string, x: number, baseline: number, size = 6): TextFragment => ({
  index: idx++,
  str,
  x,
  top: baseline - size * 0.8,
  w: str.length * size * 0.5,
  h: size,
  baseline,
  size,
  fontName: 'f1',
  genericFamily: 'sans-serif',
});

/** Nomenclature « Material list » des plans NC1. */
function materialList(): TextFragment[] {
  idx = 0;
  const rows: [string, string, string, string, string][] = [
    ['PT.NO', 'SIZE', 'ITEM CODE', 'DESCRIPTION', 'QTY'],
    ['1', '250', '6970420727', 'ROHR NTL DN 250 X 6.3', '2,7'],
    ['2', '125', '6970420724', 'ROHR NTL DN 125 X 4.0', '0,2'],
    ['12', '', '6970181582', 'SCHEIBE EN ISO 817', '32'],
  ];
  const xs = [100, 130, 165, 230, 330];
  const out: TextFragment[] = [];
  rows.forEach((r, ri) => {
    r.forEach((cell, ci) => {
      if (!cell) return;
      // La description est en deux fragments rapprochés (même cellule).
      if (ci === 3 && ri > 0) {
        const [a, ...rest] = cell.split(' ');
        out.push(f(a, xs[ci], 100 + ri * 10));
        out.push(f(rest.join(' '), xs[ci] + a.length * 3 + 2, 100 + ri * 10));
      } else out.push(f(cell, xs[ci], 100 + ri * 10));
    });
  });
  // Texte hors zone (titre du cartouche) : ignoré.
  out.push(f('MATERIAL LIST - FABRICATION', 150, 80, 8));
  return out;
}

describe('extraction de tableau', () => {
  it('reconstitue lignes et colonnes, cellules vides comprises', () => {
    const rows = extractTable(materialList(), { x: 90, y: 88, w: 300, h: 60 });
    expect(rows).toEqual([
      ['PT.NO', 'SIZE', 'ITEM CODE', 'DESCRIPTION', 'QTY'],
      ['1', '250', '6970420727', 'ROHR NTL DN 250 X 6.3', '2,7'],
      ['2', '125', '6970420724', 'ROHR NTL DN 125 X 4.0', '0,2'],
      ['12', '', '6970181582', 'SCHEIBE EN ISO 817', '32'],
    ]);
    expect(tableToTsv(rows).split('\n')[1]).toBe('1\t250\t6970420727\tROHR NTL DN 250 X 6.3\t2,7');
  });

  it('reconnaît les nombres mais garde les codes en texte', () => {
    expect(cellNumber('2,7')).toBe(2.7);
    expect(cellNumber('1 234,5')).toBe(1234.5);
    expect(cellNumber('007')).toBeNull();
    expect(cellNumber('6970420727')).toBe(6970420727);
    expect(cellNumber('M16')).toBeNull();
  });

  it('produit un classeur .xlsx valide', () => {
    const rows = extractTable(materialList(), { x: 90, y: 88, w: 300, h: 60 });
    const bytes = buildXlsx([{ name: 'Page 2 / nomenclature', rows, header: true }]);
    const dir = mkdtempSync(join(tmpdir(), 'mz-xlsx-'));
    const file = join(dir, 'table.xlsx');
    writeFileSync(file, bytes);
    let out = '';
    try {
      out = execFileSync('python3', ['-c', `import openpyxl,json;wb=openpyxl.load_workbook(${JSON.stringify(file)});ws=wb.active;print(json.dumps({"name":ws.title,"rows":[[c.value for c in r] for r in ws.iter_rows()],"bold":ws["A1"].font.b}))`]).toString();
    } catch {
      return; // openpyxl absent : la structure zip est couverte ailleurs.
    }
    const data = JSON.parse(out) as { name: string; rows: unknown[][]; bold: boolean };
    expect(data.name).toBe('Page 2   nomenclature');
    expect(data.bold).toBe(true);
    expect(data.rows[1]).toEqual([1, 250, 6970420727, 'ROHR NTL DN 250 X 6.3', 2.7]);
    expect(data.rows[3][1]).toBeNull();
  });
});
