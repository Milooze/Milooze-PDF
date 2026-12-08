/**
 * Intégration pdf-lib de l'effaceur : lecture du contenu d'une page,
 * réécriture, copies des XObjects Form modifiés, conversion des zones de
 * l'espace affiché vers l'espace utilisateur.
 */
import { PDFArray, PDFDict, PDFName, PDFRawStream, PDFStream, decodePDFRawStream, type PDFPage } from 'pdf-lib';
import { displayDownToUser } from '../geometry';
import type { Rect, Rotation } from '@/state/types';
import { eraseInContent, setStreamDecoder, type Box, type EraseOutput, type EraseTarget } from './eraser';

export function decodeStream(stream: PDFStream): Uint8Array {
  if (stream instanceof PDFRawStream) return decodePDFRawStream(stream).decode();
  const s = stream as unknown as { getUnencodedContents?: () => Uint8Array; getContents: () => Uint8Array };
  return s.getUnencodedContents ? s.getUnencodedContents() : s.getContents();
}

setStreamDecoder(decodeStream);

/** Contenu décodé d'une page (flux multiples concaténés). */
export function readPageContent(page: PDFPage): Uint8Array {
  const ctx = page.doc.context;
  const contents = page.node.Contents();
  const streams: PDFStream[] = [];
  if (contents instanceof PDFStream) streams.push(contents);
  else if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) {
      const s = ctx.lookup(contents.get(i));
      if (s instanceof PDFStream) streams.push(s);
    }
  }
  const parts = streams.map(decodeStream);
  const total = parts.reduce((n, p) => n + p.length + 1, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
    out[at++] = 0x0a;
  }
  return out;
}

/**
 * Efface les glyphes des cibles sur une page pdf-lib (la page est modifiée en
 * place : à n'appeler que sur une copie).
 */
export function erasePage(page: PDFPage, targets: EraseTarget[], opts: { compress?: boolean } = {}): EraseOutput {
  page.node.normalize();
  const ctx = page.doc.context;
  const resources = page.node.Resources();
  let counter = 0;
  const registerForm = (res: PDFDict, original: PDFStream, content: Uint8Array): string => {
    let xobjects = res.lookup(PDFName.of('XObject'));
    if (!(xobjects instanceof PDFDict)) {
      xobjects = ctx.obj({});
      res.set(PDFName.of('XObject'), xobjects as PDFDict);
    }
    const dict = xobjects as PDFDict;
    const stream = ctx.flateStream(content);
    for (const [key, value] of original.dict.entries()) {
      const k = key.asString();
      if (k !== '/Length' && k !== '/Filter' && k !== '/DecodeParms') stream.dict.set(key, value);
    }
    let name: string;
    do name = `MzForm${++counter}`;
    while (dict.has(PDFName.of(name)));
    dict.set(PDFName.of(name), ctx.register(stream));
    return name;
  };
  const content = readPageContent(page);
  const out = eraseInContent(content, { ctx, resources, targets, registerForm });
  if (out.changed) {
    // Aperçu local : pas de recompression (plusieurs secondes sur un plan CAO).
    const stream = opts.compress === false ? ctx.stream(out.bytes) : ctx.flateStream(out.bytes);
    page.node.set(PDFName.of('Contents'), ctx.obj([ctx.register(stream)]));
  }
  return out;
}

/** Rectangle de l'espace affiché (y vers le bas) → boîte en espace utilisateur. */
export function displayRectToUser(r: Rect, rotation: Rotation, view: [number, number, number, number]): Box {
  const a = displayDownToUser({ x: r.x, y: r.y }, rotation, view);
  const b = displayDownToUser({ x: r.x + r.w, y: r.y + r.h }, rotation, view);
  return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)];
}
