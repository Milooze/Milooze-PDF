/**
 * Rapport de relecture : données collectées du modèle, classeur Excel
 * (relu par openpyxl si présent), PDF mis en page (relu par pdf.js).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { setSubsetWasmLoader } from '../src/engine/subset';
import { createHbFont } from '../src/engine/typo/harfbuzz';
import { PdfTextWriter, type FontSpec } from '../src/export/fontWriter';
import { collectReview, reviewPdf, reviewTotals, reviewWorkbook } from '../src/export/reviewReport';
import type { DocumentModel, PageElement, PageModel, TextElement } from '../src/state/types';

const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

const page = (id: string, status: PageModel['status'], elements: PageElement[]): PageModel => ({
  id,
  source: null,
  width: 595,
  height: 842,
  rotation: 0,
  crop: { top: 0, right: 0, bottom: 0, left: 0 },
  status,
  label: null,
  elements,
});
const base = { rect: { x: 10, y: 10, w: 100, h: 20 }, createdAt: Date.UTC(2026, 10, 18, 10, 0), author: 'Léa' };
const style = { fontFamily: 'inter', fontWeight: 400, italic: false, fontSize: 10, lineHeight: 1.2, letterSpacing: 0, color: '#000000', align: 'left' } as TextElement['style'];

function doc(): DocumentModel {
  const ai: TextElement = {
    ...base,
    id: 't1',
    type: 'text',
    text: 'Le prix unitaire est de 12,40 € HT.',
    style,
    mask: null,
    origin: { itemIndices: [1], originalText: 'Le prix unitair est de 12,40 € HT' },
    provenance: { source: 'ai', model: 'claude-test', at: Date.UTC(2026, 10, 18, 11, 0) },
    revisions: [
      { text: 'Le prix unitair est de 12,40 € HT', at: 0, author: 'PDF', source: 'original' },
      { text: 'Le prix unitaire est de 12,40 € HT.', at: Date.UTC(2026, 10, 18, 11, 0), author: 'Léa', source: 'ai', model: 'claude-test', instruction: 'Corriger' },
    ],
  };
  const added: TextElement = { ...base, id: 't2', type: 'text', text: 'Visa du bureau d’études', style, mask: null, origin: null };
  const untouched: TextElement = { ...base, id: 't3', type: 'text', text: 'Inchangé', style, mask: null, origin: { itemIndices: [2], originalText: 'Inchangé' } };
  return {
    title: 'Rapport NC1',
    pages: [
      page('p1', 'approved', [ai, untouched, { ...base, id: 'n1', type: 'note', text: 'Vérifier la cote 7718 sur le plan.', color: '#FBBF24', resolved: false }]),
      page('p2', 'review', [added, { ...base, id: 's1', type: 'stamp', preset: 'approved', label: 'APPROUVÉ', color: '#059669', showMeta: true, date: '2026-11-18T12:00:00Z' }, { ...base, id: 'm1', type: 'markup', kind: 'highlight', parts: [], color: '#FDE047', opacity: 0.4 }]),
      page('p3', 'draft', []),
    ],
    branding: {} as DocumentModel['branding'],
    metadata: {} as DocumentModel['metadata'],
  };
}

let regular: FontSpec;
let bold: FontSpec;
beforeAll(async () => {
  setSubsetWasmLoader(async () => readFileSync('node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm'));
  const spec = async (key: string, file: string, psName: string): Promise<FontSpec> => ({ key, hb: await createHbFont(key, new Uint8Array(readFileSync(file))), psName, serif: false, mono: false, italic: false });
  regular = await spec('report-r', 'node_modules/@expo-google-fonts/arimo/400Regular/Arimo_400Regular.ttf', 'Arimo-Regular');
  bold = await spec('report-b', 'node_modules/@expo-google-fonts/arimo/700Bold/Arimo_700Bold.ttf', 'Arimo-Bold');
});

describe('rapport de relecture', () => {
  it('rassemble statuts, modifications, notes et tampons', () => {
    const d = collectReview(doc(), { fileName: 'nc1.pdf', reviewer: 'Léa', now: Date.UTC(2026, 10, 18, 14, 0) });
    expect(reviewTotals(d)).toMatchObject({ pages: 3, approved: 1, review: 1, draft: 1, changes: 2, ai: 1, notes: 1, resolved: 0, stamps: 1, annotations: 1 });
    expect(d.changes[0]).toMatchObject({ page: 1, kind: 'modified', source: 'ai', model: 'claude-test', instruction: 'Corriger' });
    expect(d.changes[1]).toMatchObject({ page: 2, kind: 'added', after: 'Visa du bureau d’études' });
    expect(d.pages[0]).toMatchObject({ changes: 1, ai: 1, notes: 1, openNotes: 1 });
  });

  it('produit un classeur Excel (les montants cités restent du texte)', () => {
    const d = collectReview(doc(), { fileName: 'nc1.pdf', reviewer: 'Léa' });
    const file = join(mkdtempSync(join(tmpdir(), 'mz-report-')), 'r.xlsx');
    writeFileSync(file, reviewWorkbook(d));
    let out = '';
    try {
      out = execFileSync('python3', ['-c', `import openpyxl,json,warnings;warnings.simplefilter('ignore');wb=openpyxl.load_workbook(${JSON.stringify(file)});print(json.dumps({"sheets":wb.sheetnames,"mod":[[c.value for c in r] for r in wb["Modifications"].iter_rows()],"pages":[[c.value for c in r] for r in wb["Pages"].iter_rows()]},ensure_ascii=False))`]).toString();
    } catch {
      return;
    }
    const x = JSON.parse(out) as { sheets: string[]; mod: unknown[][]; pages: unknown[][] };
    expect(x.sheets).toEqual(['Synthèse', 'Pages', 'Modifications', 'Notes', 'Tampons']);
    expect(x.mod[1].slice(0, 4)).toEqual([1, 'Texte modifié', 'Le prix unitair est de 12,40 € HT', 'Le prix unitaire est de 12,40 € HT.']);
    expect(x.pages[1]).toEqual([1, 'Validée', 1, 1, 1, 1, 0, 0]);
  });

  it('produit un PDF lisible', async () => {
    const d = collectReview(doc(), { fileName: 'nc1.pdf', reviewer: 'Léa' });
    const bytes = await reviewPdf(d, { writer: (out) => new PdfTextWriter(out), regular, bold });
    const pdf = await pdfjs.getDocument({ data: bytes, isEvalSupported: false } as never).promise;
    try {
      const page = await pdf.getPage(1);
      const text = ((await page.getTextContent()).items as { str: string }[]).map((i) => i.str).join(' ');
      for (const s of ['RAPPORT DE RELECTURE', 'Rapport NC1', 'Textes modifiés', 'unitaire', 'Visa', 'Vérifier la cote 7718', 'APPROUVÉ', 'Page 1 / 1']) expect(text).toContain(s);
    } finally {
      await pdf.loadingTask.destroy();
    }
  });
});
