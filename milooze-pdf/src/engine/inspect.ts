/**
 * Inspection structurelle d'un PDF avec pdf-lib : profil colorimétrique
 * (OutputIntent), polices non incorporées, formulaires. Sert au contrôle
 * préalable de l'export PDF/A et à la barre d'état.
 */
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFString, PDFStream } from 'pdf-lib';

function decodeText(obj: unknown): string | null {
  if (obj instanceof PDFString || obj instanceof PDFHexString) {
    try {
      return obj.decodeText();
    } catch {
      return null;
    }
  }
  if (obj instanceof PDFName) return obj.decodeText();
  return null;
}

function lookupDict(doc: PDFDocument, obj: unknown): PDFDict | null {
  const resolved = obj instanceof PDFRef ? doc.context.lookup(obj) : obj;
  if (resolved instanceof PDFDict) return resolved;
  if (resolved instanceof PDFStream) return resolved.dict;
  return null;
}

function fontIsEmbedded(doc: PDFDocument, font: PDFDict): boolean {
  const subtype = font.get(PDFName.of('Subtype'));
  if (subtype instanceof PDFName && subtype.asString() === '/Type3') return true;
  let descriptorHolder = font;
  if (subtype instanceof PDFName && subtype.asString() === '/Type0') {
    const descendants = doc.context.lookup(font.get(PDFName.of('DescendantFonts')));
    if (descendants instanceof PDFArray && descendants.size() > 0) {
      const child = lookupDict(doc, descendants.get(0));
      if (child) descriptorHolder = child;
    }
  }
  const descriptor = lookupDict(doc, descriptorHolder.get(PDFName.of('FontDescriptor')));
  if (!descriptor) return false;
  return ['FontFile', 'FontFile2', 'FontFile3'].some((k) => descriptor.has(PDFName.of(k)));
}

function collectFonts(doc: PDFDocument, resources: PDFDict | null, out: Set<string>, depth = 0): void {
  if (!resources || depth > 3) return;
  const fonts = lookupDict(doc, resources.get(PDFName.of('Font')));
  if (fonts) {
    for (const [, ref] of fonts.entries()) {
      const font = lookupDict(doc, ref);
      if (!font) continue;
      if (!fontIsEmbedded(doc, font)) {
        const base = font.get(PDFName.of('BaseFont'));
        const name = base instanceof PDFName ? base.decodeText().replace(/^[A-Z]{6}\+/, '') : 'Police sans nom';
        out.add(name);
      }
    }
  }
  const xobjects = lookupDict(doc, resources.get(PDFName.of('XObject')));
  if (xobjects) {
    for (const [, ref] of xobjects.entries()) {
      const xo = lookupDict(doc, ref);
      if (!xo) continue;
      const sub = xo.get(PDFName.of('Subtype'));
      if (sub instanceof PDFName && sub.asString() === '/Form') {
        collectFonts(doc, lookupDict(doc, xo.get(PDFName.of('Resources'))), out, depth + 1);
      }
    }
  }
}

export interface Inspection {
  encrypted: boolean;
  outputIntent: string | null;
  nonEmbeddedFonts: string[];
  hasForms: boolean;
}

export async function inspectPdf(bytes: Uint8Array): Promise<Inspection> {
  const doc = await PDFDocument.load(bytes, {
    ignoreEncryption: true,
    updateMetadata: false,
    throwOnInvalidObject: false,
  });
  const nonEmbedded = new Set<string>();
  const pages = doc.getPages();
  const limit = Math.min(pages.length, 400);
  for (let i = 0; i < limit; i++) {
    const node = pages[i].node;
    const res = node.Resources();
    collectFonts(doc, res ?? null, nonEmbedded);
  }
  let outputIntent: string | null = null;
  const intents = doc.catalog.lookup(PDFName.of('OutputIntents'));
  if (intents instanceof PDFArray && intents.size() > 0) {
    const first = lookupDict(doc, intents.get(0));
    if (first) {
      outputIntent =
        decodeText(first.lookup(PDFName.of('OutputConditionIdentifier'))) ??
        decodeText(first.lookup(PDFName.of('Info'))) ??
        decodeText(first.lookup(PDFName.of('OutputCondition')));
    }
  }
  const acro = doc.catalog.lookup(PDFName.of('AcroForm'));
  let hasForms = false;
  if (acro instanceof PDFDict) {
    const fields = acro.lookup(PDFName.of('Fields'));
    hasForms = fields instanceof PDFArray && fields.size() > 0;
  }
  return {
    encrypted: doc.isEncrypted,
    outputIntent,
    nonEmbeddedFonts: [...nonEmbedded].sort(),
    hasForms,
  };
}
