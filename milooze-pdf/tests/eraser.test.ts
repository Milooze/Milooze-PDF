import { existsSync, readFileSync } from 'node:fs';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { erasePage } from '../src/engine/content/pageContent';
import { parseContent } from '../src/engine/content/lexer';
import type { Box } from '../src/engine/content/eraser';

const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

interface Item {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

async function items(bytes: Uint8Array, pageNo = 1): Promise<Item[]> {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false } as never).promise;
  const page = await doc.getPage(pageNo);
  const tc = await page.getTextContent();
  return (tc.items as { str: string; transform: number[]; width: number; height: number }[])
    .filter((i) => 'str' in i && i.str.trim())
    .map((i) => ({ str: i.str, x: i.transform[4], y: i.transform[5], w: i.width, h: i.height || Math.hypot(i.transform[2], i.transform[3]) }));
}

async function eraseAndSave(src: Uint8Array, pageIndex: number, targets: { id: string; rects: Box[] }[]) {
  const source = await PDFDocument.load(src);
  const out = await PDFDocument.create();
  const [page] = await out.copyPages(source, [pageIndex]);
  out.addPage(page);
  const report = erasePage(page, targets.map((t) => ({ ...t, kind: 'text' as const })));
  return { bytes: await out.save(), report };
}

describe('analyse lexicale des flux de contenu', () => {
  it('gère chaînes échappées, tableaux, commentaires et images en ligne', () => {
    const src = new TextEncoder().encode('% commentaire\nBT /F1 12 Tf (a\\(b\\)c\\101) Tj [<0041> -120 (z)] TJ ET\nBI /W 2 /H 1 /BPC 8 /CS /G ID \u0000EIÿ EI\nq 1 0 0 1 5 5 cm Q');
    const ops = parseContent(src);
    expect(ops.map((o) => o.op)).toEqual(['BT', 'Tf', 'Tj', 'TJ', 'ET', 'BI', 'q', 'cm', 'Q']);
    const tj = ops[2].operands[0] as { bytes: Uint8Array };
    expect(new TextDecoder().decode(tj.bytes)).toBe('a(b)cA');
    expect((ops[3].operands[0] as unknown[]).length).toBe(3);
  });
});

describe('effacement natif de glyphes', () => {
  it('efface un mot (police standard sans /Widths) sans déplacer la suite de la ligne', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([400, 200]);
    page.drawText('Bonjour monde Milooze', { x: 40, y: 100, size: 14, font });
    page.drawText('Ligne suivante', { x: 40, y: 70, size: 14, font });
    const src = await doc.save();
    const before = await items(src);
    const x0 = 40 + font.widthOfTextAtSize('Bonjour ', 14);
    const x1 = 40 + font.widthOfTextAtSize('Bonjour monde', 14);
    const { bytes, report } = await eraseAndSave(src, 0, [{ id: 'e1', rects: [[x0 - 0.5, 96, x1 + 0.5, 112]] }]);
    expect(report.erased.get('e1')).toBe(5);
    expect(report.unsupported.size).toBe(0);
    const after = await items(bytes);
    const text = after.map((i) => i.str).join('|');
    expect(text).not.toContain('monde');
    expect(text).toContain('Bonjour');
    expect(text).toContain('Milooze');
    expect(text).toContain('Ligne suivante');
    // La position du texte conservé est inchangée.
    const lineBefore = before.find((i) => i.str.includes('Bonjour'))!;
    const kept = after.filter((i) => Math.abs(i.y - lineBefore.y) < 0.1);
    expect(Math.abs(kept[0].x - lineBefore.x)).toBeLessThan(0.01);
  });

  // Ce test lit un PDF personnel qui n'est pas versionné dans ce dépôt : il ne tourne que s'il est présent.
  it.skipIf(!existsSync('../CV_BAUDOIN_Mathis.pdf'))('efface un paragraphe réel du CV (polices TrueType incorporées) sans toucher au reste', async () => {
    const src = new Uint8Array(readFileSync('../CV_BAUDOIN_Mathis.pdf'));
    const before = await items(src);
    const para = before.filter((i) => /Étudiant en 3e année|actuellement|apprenti chez ORECA|ingénieur de l’ISEN|avec option systèmes/.test(i.str));
    expect(para.length).toBeGreaterThan(0);
    const rects: Box[] = para.map((i) => [i.x - 0.5, i.y - i.h * 0.25, i.x + i.w + 0.5, i.y + i.h * 0.85]);
    const { bytes, report } = await eraseAndSave(src, 0, [{ id: 'profil', rects }]);
    const expected = para.reduce((n, i) => n + i.str.replace(/\s/g, '').length, 0);
    expect(report.unsupported.size).toBe(0);
    expect(report.erased.get('profil')).toBeGreaterThanOrEqual(Math.floor(expected * 0.9));
    const after = await items(bytes);
    const afterText = after.map((i) => i.str).join(' ');
    expect(afterText).not.toMatch(/Étudiant en 3e année/);
    // Tout le reste est intact, au même endroit.
    const others = before.filter((i) => !para.includes(i));
    for (const o of others) {
      expect(after.some((a) => a.str === o.str && Math.abs(a.x - o.x) < 0.05 && Math.abs(a.y - o.y) < 0.05)).toBe(true);
    }
  });

  it('ne recompose pas une page pour un fond uni, mais signale les tracés porteurs d’information', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 400]);
    const content = '0.1 0.2 0.5 rg 0 0 120 400 re f\n0 0 1 rg 10 10 m 50 50 l 60 10 l h f\n/Pattern cs /P0 scn 200 300 40 40 re f\n';
    page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.stream(content)));
    const run = (rect: Box) => erasePage(page, [{ id: 'z', rects: [rect], kind: 'redact' }]);
    // Zone sur le seul fond uni de la colonne : rien à recomposer.
    expect(run([80, 200, 110, 220]).vectorHits.size).toBe(0);
    // Zone sur le triangle (tracé quelconque) : signalé.
    expect(run([20, 15, 40, 30]).vectorHits.has('z')).toBe(true);
    // Rectangle rempli par un motif : signalé par prudence.
    expect(run([210, 310, 220, 320]).vectorHits.has('z')).toBe(true);
  });
});

describe('flux de contenu volumineux (plans CAO)', () => {
  it('efface un libellé dans un flux de 1,5 million d’opérations sans tout garder en mémoire', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([842, 595]);
    page.drawText('CLASSE A041', { x: 600, y: 200, size: 12, font });
    page.drawText('Légende conservée', { x: 600, y: 180, size: 12, font });
    // 500 000 segments de tracé (3 opérations chacun), comme un plan imprimé en PDF.
    const parts: string[] = ['q 0.2 w'];
    for (let i = 0; i < 500_000; i++) {
      const x = (i * 7.31) % 800;
      const y = (i * 3.17) % 560;
      parts.push(`${x.toFixed(2)} ${y.toFixed(2)} m ${(x + 3.5).toFixed(2)} ${(y + 1.25).toFixed(2)} l S`);
    }
    parts.push('Q');
    const drawing = doc.context.flateStream(parts.join('\n'));
    const contents = page.node.Contents();
    const existing = contents ? [contents] : [];
    page.node.set(PDFName.of('Contents'), doc.context.obj([doc.context.register(drawing), ...existing.flatMap((c) => ('asArray' in c ? (c as unknown as { asArray(): unknown[] }).asArray() : [c]))] as never));
    const bytes = await doc.save();
    const before = await items(bytes);
    const label = before.find((i) => i.str === 'CLASSE A041')!;
    const t0 = performance.now();
    const { bytes: out, report } = await eraseAndSave(bytes, 0, [{ id: 'label', rects: [[label.x - 1, label.y - 3, label.x + label.w + 1, label.y + 10]] }]);
    const elapsed = performance.now() - t0;
    expect(report.erased.get('label')).toBe(11); // espace compris
    const after = (await items(out)).map((i) => i.str);
    expect(after).not.toContain('CLASSE A041');
    expect(after).toContain('Légende conservée');
    // Garde-fou large (machines de CI lentes) : l'ancien analyseur dépassait 10 s.
    expect(elapsed).toBeLessThan(8000);
  }, 60000);
});
