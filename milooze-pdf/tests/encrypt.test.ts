/**
 * Protection par mot de passe (AES-256, révision 6) : le fichier ne s'ouvre
 * qu'avec le bon mot de passe, le texte reste intact, les droits sont lus par
 * les lecteurs.
 */
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { permissionBits, protectPdf } from '../src/export/encrypt';

const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

async function sample(): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([400, 300]);
  page.drawText('Rapport confidentiel — réservé', { x: 40, y: 200, size: 14, font });
  doc.setTitle('Rapport interne');
  return doc;
}

async function open(bytes: Uint8Array, password?: string) {
  const task = pdfjs.getDocument({ data: bytes.slice(), password, isEvalSupported: false } as never);
  return task.promise;
}

describe('protection par mot de passe', () => {
  it('chiffre le document : illisible sans mot de passe, intact avec', async () => {
    const doc = await sample();
    await protectPdf(doc, { userPassword: 'Secret-42', permissions: { print: true, copy: false, modify: false } });
    const bytes = await doc.save({ useObjectStreams: false });
    const raw = new TextDecoder('latin1').decode(bytes);
    expect(raw).toContain('/Encrypt');
    expect(raw).not.toContain('Rapport interne');

    await expect(open(bytes)).rejects.toMatchObject({ name: 'PasswordException' });
    await expect(open(bytes, 'mauvais')).rejects.toMatchObject({ name: 'PasswordException' });

    const pdf = await open(bytes, 'Secret-42');
    const text = await (await pdf.getPage(1)).getTextContent();
    expect((text.items as { str: string }[]).map((i) => i.str).join('')).toContain('Rapport confidentiel');
    expect((await pdf.getMetadata()).info).toMatchObject({ Title: 'Rapport interne', EncryptFilterName: 'Standard' });
    // Droits : impression oui, copie et modification non.
    const perms = [...((await pdf.getPermissions()) ?? [])];
    expect(perms).toContain(pdfjs.PermissionFlag.PRINT);
    expect(perms).not.toContain(pdfjs.PermissionFlag.COPY);
    expect(perms).not.toContain(pdfjs.PermissionFlag.MODIFY_CONTENTS);
    await pdf.loadingTask.destroy();
  }, 30000);

  it('restreint les droits sans mot de passe d’ouverture', async () => {
    const doc = await sample();
    await protectPdf(doc, { userPassword: '', permissions: { print: false, copy: true, modify: false } });
    const pdf = await open(await doc.save({ useObjectStreams: false }));
    const perms = [...((await pdf.getPermissions()) ?? [])];
    expect(perms).toContain(pdfjs.PermissionFlag.COPY);
    expect(perms).not.toContain(pdfjs.PermissionFlag.PRINT);
    await pdf.loadingTask.destroy();
  }, 30000);

  it('calcule les bits de droits de la norme', () => {
    expect(permissionBits({ print: true, copy: true, modify: true }) >>> 0).toBe(0xfffffffc);
    expect((permissionBits({ print: false, copy: false, modify: false }) >>> 0) & 0xffc).toBe(0x0c0 | 256 | 512);
  });
});
