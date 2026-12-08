/**
 * Signets et liens : liens internes recâblés sur les pages exportées (sans
 * page orpheline), retirés si leur cible n'est pas exportée ; destinations
 * nommées résolues ; plan écrit puis relu par pdf.js ; adresses détectées.
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRef, PDFString } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { addLinkAnnotation, attachInternalLinks, detachInternalLinks, findUrls, guessLinkTarget, readOutline, writeOutline } from '../src/engine/links';

const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

/** Source de 3 pages : page 1 porte trois liens (vers p.3, vers p.2 par nom, action GoTo vers p.3). */
async function source(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const pages = [doc.addPage([400, 600]), doc.addPage([400, 600]), doc.addPage([400, 600])];
  pages.forEach((p, i) => p.drawText(`Page ${i + 1}`, { x: 50, y: 550, size: 20 }));
  const ctx = doc.context;
  const link = (extra: Record<string, unknown>) => ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 500, 150, 520], Border: [0, 0, 0], ...extra }));
  const toP3 = link({ Dest: [pages[2].ref, 'XYZ', 0, 400, null] });
  const named = link({ Dest: PDFString.of('chapitre2') });
  const action = link({ A: { S: 'GoTo', D: [pages[2].ref, 'Fit'] } });
  pages[0].node.set(PDFName.of('Annots'), ctx.obj([toP3, named, action]));
  const dests = ctx.obj({ Names: [PDFString.of('chapitre2'), ctx.obj([pages[1].ref, 'Fit'])] });
  doc.catalog.set(PDFName.of('Names'), ctx.obj({ Dests: ctx.register(dests) }));
  return doc.save();
}

function pageObjects(doc: PDFDocument): number {
  let n = 0;
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict && obj.get(PDFName.of('Type'))?.toString() === '/Page') n++;
  }
  return n;
}

describe('liens internes à l’export', () => {
  it('recâble les liens sur les pages exportées et retire ceux dont la cible manque', async () => {
    const src = await PDFDocument.load(await source());
    expect(detachInternalLinks(src, 'src_a')).toBe(3);
    // Export des pages 1 et 3 seulement (la page 2 est retirée).
    const out = await PDFDocument.create();
    const copied = await out.copyPages(src, [0, 2]);
    copied.forEach((p) => out.addPage(p));
    // Aucune page orpheline copiée à travers les destinations.
    expect(pageObjects(out)).toBe(2);
    const res = attachInternalLinks(out, copied, (id, index) => (id === 'src_a' && index === 0 ? copied[0].ref : id === 'src_a' && index === 2 ? copied[1].ref : null));
    expect(res).toEqual({ kept: 2, dropped: 1 });
    const annots = copied[0].node.lookup(PDFName.of('Annots'), PDFArray);
    expect(annots.size()).toBe(2);
    const dests = annots.asArray().map((r) => (out.context.lookup(r) as PDFDict).lookup(PDFName.of('Dest'), PDFArray));
    for (const d of dests) expect((d.get(0) as PDFRef).toString()).toBe(copied[1].ref.toString());
    expect((dests[0].get(3) as PDFNumber).asNumber()).toBe(400);
    // Les marques internes ne restent pas dans le fichier.
    const first = out.context.lookup(annots.get(0)) as PDFDict;
    expect(first.has(PDFName.of('MZPage'))).toBe(false);
  });
});

describe('plan du document', () => {
  it('écrit un plan imbriqué relu par pdf.js', async () => {
    const out = await PDFDocument.create();
    const pages = [out.addPage([400, 600]), out.addPage([400, 600]), out.addPage([400, 600])];
    const n = writeOutline(out, [
      { title: 'Introduction', page: pages[0].ref, children: [] },
      { title: 'Chapitre 2 — Essais', page: pages[1].ref, top: 300, children: [{ title: 'Résultats', page: pages[2].ref, children: [] }] },
    ]);
    expect(n).toBe(3);
    addLinkAnnotation(out, pages[0], [10, 10, 100, 30], { url: 'https://example.org/rapport' });
    addLinkAnnotation(out, pages[0], [10, 40, 100, 60], { page: pages[2].ref });
    const bytes = await out.save();
    const doc = await pdfjs.getDocument({ data: bytes, isEvalSupported: false } as never).promise;
    try {
      const outline = await readOutline(doc as never);
      expect(outline.map((o) => o.title)).toEqual(['Introduction', 'Chapitre 2 — Essais']);
      expect(outline[1]).toMatchObject({ pageIndex: 1, top: 300 });
      expect(outline[1].children).toMatchObject([{ title: 'Résultats', pageIndex: 2 }]);
      const annots = await (await doc.getPage(1)).getAnnotations();
      const links = annots.filter((a: { subtype: string }) => a.subtype === 'Link') as { url?: string; dest?: unknown }[];
      expect(links.map((l) => l.url ?? 'interne')).toEqual(['https://example.org/rapport', 'interne']);
    } finally {
      await doc.loadingTask.destroy();
    }
  });
});

describe('adresses dans le texte', () => {
  it('trouve adresses web et courriels, sans la ponctuation finale', () => {
    expect(findUrls('Voir www.milooze.fr/doc, ou https://exemple.org/a?b=1. Contact : bureau.etudes@nc1.fr').map((u) => u.url)).toEqual([
      'https://www.milooze.fr/doc',
      'https://exemple.org/a?b=1',
      'mailto:bureau.etudes@nc1.fr',
    ]);
  });
  it('devine la cible d’un lien', () => {
    expect(guessLinkTarget('voir page 12')).toEqual({ pageNumber: 12 });
    expect(guessLinkTarget('cf. p. 3')).toEqual({ pageNumber: 3 });
    expect(guessLinkTarget('https://a.fr')).toEqual({ url: 'https://a.fr' });
    expect(guessLinkTarget('Conclusion')).toBeNull();
  });
});
