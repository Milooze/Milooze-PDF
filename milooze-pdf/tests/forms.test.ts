/**
 * Formulaires PDF : lecture des champs (pdf.js), écriture des valeurs saisies
 * (pdf-lib), formulaire toujours remplissable après copie des pages, ou figé.
 */
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { attachAnnotationPages, detachAnnotationPages, displayFontSize, fillForm, formKey, rebuildAcroForm, valuesForSource, viewportRect, widgetsFromAnnotations, type PdfjsWidget } from '../src/engine/forms';
import type { FormFieldValue } from '../src/state/types';

const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

async function samplePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  await doc.embedFont(StandardFonts.Helvetica);
  const form = doc.getForm();
  const name = form.createTextField('client.nom');
  name.setText('Dupont');
  name.addToPage(page, { x: 120, y: 712, width: 250, height: 22 });
  const notes = form.createTextField('remarques');
  notes.enableMultiline();
  notes.addToPage(page, { x: 140, y: 600, width: 300, height: 80 });
  form.createCheckBox('urgent').addToPage(page, { x: 50, y: 560, width: 16, height: 16 });
  const lieu = form.createRadioGroup('lieu');
  lieu.addOptionToPage('atelier', page, { x: 50, y: 520, width: 14, height: 14 });
  lieu.addOptionToPage('chantier', page, { x: 150, y: 520, width: 14, height: 14 });
  lieu.select('atelier');
  const pays = form.createDropdown('pays');
  pays.addOptions(['France', 'Belgique', 'Suisse']);
  pays.select('France');
  pays.addToPage(page, { x: 50, y: 470, width: 150, height: 22 });
  const pieces = form.createOptionList('pieces');
  pieces.addOptions(['Vis', 'Écrou', 'Rondelle']);
  pieces.enableMultiselect();
  pieces.addToPage(page, { x: 250, y: 420, width: 150, height: 70 });
  return doc.save();
}

async function readFields(bytes: Uint8Array) {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false } as never).promise;
  const page = await doc.getPage(1);
  const anns = (await page.getAnnotations({ intent: 'display' })) as PdfjsWidget[];
  const vp = page.getViewport({ scale: 1 });
  const widgets = widgetsFromAnnotations(anns, (r) => viewportRect(vp, r));
  const acroForm = ((await doc.getMetadata()).info as { IsAcroFormPresent?: boolean }).IsAcroFormPresent === true;
  await doc.loadingTask.destroy();
  return { widgets, acroForm };
}

describe('formulaires PDF', () => {
  it('lit les champs remplissables et leurs valeurs, dans l’espace de la page', async () => {
    const { widgets } = await readFields(await samplePdf());
    const by = (n: string) => widgets.filter((w) => w.fieldName === n);
    expect(by('client.nom')[0]).toMatchObject({ kind: 'text', value: 'Dupont', multiline: false });
    // Espace de base (y vers le bas) : bas du champ à 842 − 712.
    expect(by('client.nom')[0].rect.y + by('client.nom')[0].rect.h).toBeCloseTo(842 - 711.5, 0);
    expect(by('remarques')[0]).toMatchObject({ kind: 'text', multiline: true, value: '' });
    expect(by('urgent')[0]).toMatchObject({ kind: 'checkbox', value: false, onValue: 'Yes' });
    expect(by('lieu').map((w) => w.onValue)).toEqual(['atelier', 'chantier']);
    expect(by('lieu')[0].value).toBe('atelier');
    expect(by('pays')[0]).toMatchObject({ kind: 'combo', value: 'France' });
    expect(by('pays')[0].options!.map((o) => o.value)).toEqual(['France', 'Belgique', 'Suisse']);
    expect(by('pieces')[0]).toMatchObject({ kind: 'list', multiSelect: true, value: [] });
    // Corps d'affichage raisonnable même quand le PDF demande « auto » (0) ou un corps démesuré.
    expect(displayFontSize(by('remarques')[0])).toBe(10);
    expect(displayFontSize(by('client.nom')[0])).toBeLessThanOrEqual(22 * 0.85);
  });

  it('écrit les valeurs saisies et garde le formulaire remplissable après copie des pages', async () => {
    const src = await PDFDocument.load(await samplePdf());
    const all: Record<string, FormFieldValue> = {
      [formKey('s1', 'client.nom')]: 'Martin',
      [formKey('s1', 'remarques')]: 'Fuite sur la bride\nà reprendre',
      [formKey('s1', 'urgent')]: true,
      [formKey('s1', 'lieu')]: 'chantier',
      [formKey('s1', 'pays')]: 'Belgique',
      [formKey('s1', 'pieces')]: ['Vis', 'Écrou'],
      [formKey('s2', 'autre')]: 'ignoré',
    };
    const values = valuesForSource(all, 's1');
    expect(values.size).toBe(6);
    const report = fillForm(src, values);
    expect(report).toEqual({ filled: 6, problems: [] });

    // Export : pages copiées dans un nouveau document, formulaire recâblé.
    detachAnnotationPages(src);
    const out = await PDFDocument.create();
    const [page] = await out.copyPages(src, [0]);
    out.addPage(page);
    attachAnnotationPages(out, [page]);
    expect(rebuildAcroForm(out, [page], [src])).toBe(6);
    // Une seule page dans le fichier (pas de copie orpheline suivie par /P).
    const pages = out.context.enumerateIndirectObjects().filter(([, o]) => String((o as { get?: (k: unknown) => unknown }).get?.(PDFName.of('Type')) ?? '') === '/Page');
    expect(pages).toHaveLength(1);
    const bytes = await out.save();
    const { widgets, acroForm } = await readFields(bytes);
    const v = (n: string) => widgets.find((w) => w.fieldName === n)!.value;
    expect(v('client.nom')).toBe('Martin');
    expect(v('remarques')).toBe('Fuite sur la bride\nà reprendre');
    expect(v('urgent')).toBe(true);
    expect(v('lieu')).toBe('chantier');
    expect(v('pays')).toBe('Belgique');
    expect(v('pieces')).toEqual(['Vis', 'Écrou']);
    // Champs déclarés dans /AcroForm : remplissables dans un lecteur PDF.
    expect(acroForm).toBe(true);
    const names = (await PDFDocument.load(bytes)).getForm().getFields().map((f) => f.getName());
    expect(names.sort()).toEqual(['client.nom', 'lieu', 'pays', 'pieces', 'remarques', 'urgent']);
  });

  it('fige le formulaire sur demande (plus de champs, valeurs dans la page)', async () => {
    const src = await PDFDocument.load(await samplePdf());
    const report = fillForm(src, new Map([['client.nom', 'Martin']]), { flatten: true });
    expect(report.filled).toBe(1);
    const bytes = await src.save();
    const { widgets } = await readFields(bytes);
    expect(widgets).toHaveLength(0);
    const doc = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false } as never).promise;
    const text = await (await doc.getPage(1)).getTextContent();
    expect((text.items as { str: string }[]).map((i) => i.str).join(' ')).toContain('Martin');
    await doc.loadingTask.destroy();
  });

  it('signale un champ introuvable sans bloquer les autres', async () => {
    const src = await PDFDocument.load(await samplePdf());
    const report = fillForm(src, new Map<string, FormFieldValue>([['absent', 'x'], ['urgent', true]]));
    expect(report.filled).toBe(1);
    expect(report.problems[0]).toContain('absent');
  });
});
