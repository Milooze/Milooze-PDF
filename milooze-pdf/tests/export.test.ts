import { describe, expect, it } from 'vitest';
import { resolveTokens } from '../src/engine/branding';
import { detectGenerator } from '../src/engine/generator';
import { srgbIccProfile } from '../src/export/icc';
import { buildXmp } from '../src/export/pdfa';
import { toMarkdown, type StructuredDocument } from '../src/export/structured';

describe('profil ICC sRGB', () => {
  it('a un en-tête ICC v2 valide et une table de balises cohérente', () => {
    const icc = srgbIccProfile();
    const view = new DataView(icc.buffer, icc.byteOffset, icc.byteLength);
    expect(view.getUint32(0)).toBe(icc.length);
    expect(String.fromCharCode(...icc.subarray(36, 40))).toBe('acsp');
    expect(String.fromCharCode(...icc.subarray(12, 16))).toBe('mntr');
    const count = view.getUint32(128);
    expect(count).toBe(9);
    for (let i = 0; i < count; i++) {
      const offset = view.getUint32(132 + i * 12 + 4);
      const size = view.getUint32(132 + i * 12 + 8);
      expect(offset + size).toBeLessThanOrEqual(icc.length);
      expect(offset % 4).toBe(0);
    }
  });
});

describe('métadonnées PDF/A', () => {
  it('déclare PDF/A-2b et échappe le XML', () => {
    const xmp = buildXmp(
      { title: 'R&D <test>', author: 'A', subject: '', keywords: '', creator: 'C', producer: 'P', date: new Date('2026-01-02T03:04:05Z') },
      '00000000-0000-0000-0000-000000000000',
    );
    expect(xmp).toContain('<pdfaid:part>2</pdfaid:part>');
    expect(xmp).toContain('<pdfaid:conformance>B</pdfaid:conformance>');
    expect(xmp).toContain('R&amp;D &lt;test&gt;');
    expect(xmp).toContain('<xmp:CreateDate>2026-01-02T03:04:05Z</xmp:CreateDate>');
  });
});

describe('jetons et détection d’origine', () => {
  it('remplace les jetons d’en-tête', () => {
    expect(resolveTokens('Page {page} sur {total} — {title}', { page: 2, total: 9, title: 'Rapport', author: '', date: '', fileName: '' })).toBe('Page 2 sur 9 — Rapport');
  });

  it('reconnaît les générateurs courants', () => {
    expect(detectGenerator('ReportLab PDF Library - www.reportlab.com')).toBe('ReportLab (Python)');
    expect(detectGenerator(null, 'Skia/PDF m120')).toBe('Chrome / Skia (impression navigateur)');
    expect(detectGenerator('Mon outil maison')).toBeNull();
  });
});

describe('export Markdown', () => {
  it('produit titres, listes et notes', () => {
    const doc: StructuredDocument = {
      meta: { title: 'Rapport', author: 'Moi', subject: '', keywords: '', pages: 1, source: null, generator: null, exportedAt: '2026-01-01T00:00:00Z', tool: 'x' },
      pages: [
        {
          number: 1,
          width: 595,
          height: 842,
          rotation: 0,
          status: 'draft',
          label: null,
          blocks: [
            { type: 'heading', level: 1, text: 'Titre', bbox: { x: 0, y: 0, w: 1, h: 1 }, fontSize: 24 },
            { type: 'paragraph', text: 'Du texte *important*', bbox: { x: 0, y: 0, w: 1, h: 1 }, fontSize: 11 },
            { type: 'list-item', text: 'Premier point', bbox: { x: 0, y: 0, w: 1, h: 1 }, fontSize: 11 },
          ],
          annotations: [{ type: 'note', text: 'À vérifier', author: 'Moi', resolved: false, bbox: { x: 0, y: 0, w: 1, h: 1 } }],
        },
      ],
    };
    const md = toMarkdown(doc);
    expect(md).toContain('# Titre');
    expect(md).toContain('Du texte \\*important\\*');
    expect(md).toContain('- Premier point');
    expect(md).toContain('> **Note de révision** (Moi) : À vérifier');
  });
});
