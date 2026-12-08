/**
 * Recompression des images pour le profil « Web » : les images matricielles
 * volumineuses sont réduites (côté max 1600 px) et réencodées en JPEG.
 * Une image n'est remplacée que si le résultat est nettement plus léger ;
 * les formats non sûrs (CMJN, indexé, masques, Decode…) sont laissés intacts.
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, decodePDFRawStream } from 'pdf-lib';

const MAX_SIDE = 1600;
const JPEG_QUALITY = 0.75;
const MIN_BYTES = 40 * 1024;

export interface CompressionStats {
  examined: number;
  recompressed: number;
  savedBytes: number;
}

function name(dict: PDFDict, key: string): string | null {
  const v = dict.lookup(PDFName.of(key));
  return v instanceof PDFName ? v.asString() : null;
}

function num(dict: PDFDict, key: string): number | null {
  const v = dict.lookup(PDFName.of(key));
  return v instanceof PDFNumber ? v.asNumber() : null;
}

function singleFilter(dict: PDFDict): string | null | 'multiple' {
  const f = dict.lookup(PDFName.of('Filter'));
  if (!f) return null;
  if (f instanceof PDFName) return f.asString();
  if (f instanceof PDFArray) {
    if (f.size() === 1) {
      const only = f.lookup(0);
      return only instanceof PDFName ? only.asString() : 'multiple';
    }
    return 'multiple';
  }
  return 'multiple';
}

function colorComponents(doc: PDFDocument, dict: PDFDict): 1 | 3 | null {
  const cs = dict.lookup(PDFName.of('ColorSpace'));
  if (cs instanceof PDFName) {
    if (cs.asString() === '/DeviceRGB') return 3;
    if (cs.asString() === '/DeviceGray') return 1;
    return null;
  }
  if (cs instanceof PDFArray && cs.size() === 2) {
    const kind = cs.lookup(0);
    if (kind instanceof PDFName && kind.asString() === '/ICCBased') {
      const ref = cs.get(1);
      const stream = ref instanceof PDFRef ? doc.context.lookup(ref) : ref;
      const n = stream && 'dict' in (stream as object) ? (stream as PDFRawStream).dict.lookup(PDFName.of('N')) : null;
      const comps = n instanceof PDFNumber ? n.asNumber() : 0;
      return comps === 3 ? 3 : comps === 1 ? 1 : null;
    }
  }
  return null;
}

async function toBitmap(stream: PDFRawStream, filter: string | null, comps: 1 | 3, w: number, h: number): Promise<ImageBitmap | HTMLCanvasElement | null> {
  if (filter === '/DCTDecode') {
    return createImageBitmap(new Blob([stream.contents as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }));
  }
  if (filter === '/FlateDecode' || filter === null) {
    const raw = decodePDFRawStream(stream).decode();
    if (raw.length < w * h * comps) return null;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const img = ctx.createImageData(w, h);
    const out = img.data;
    for (let i = 0, j = 0; i < w * h; i++, j += comps) {
      const o = i * 4;
      if (comps === 3) {
        out[o] = raw[j];
        out[o + 1] = raw[j + 1];
        out[o + 2] = raw[j + 2];
      } else {
        out[o] = out[o + 1] = out[o + 2] = raw[j];
      }
      out[o + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }
  return null;
}

function canvasToJpeg(canvas: HTMLCanvasElement): Promise<Uint8Array | null> {
  return new Promise((resolve) =>
    canvas.toBlob(
      (blob) => {
        if (!blob) return resolve(null);
        blob.arrayBuffer().then((b) => resolve(new Uint8Array(b)), () => resolve(null));
      },
      'image/jpeg',
      JPEG_QUALITY,
    ),
  );
}

export async function recompressImages(doc: PDFDocument, onProgress?: (ratio: number) => void): Promise<CompressionStats> {
  const stats: CompressionStats = { examined: 0, recompressed: 0, savedBytes: 0 };
  const candidates: [PDFRef, PDFRawStream][] = [];
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    if (name(obj.dict, 'Subtype') !== '/Image') continue;
    candidates.push([ref, obj]);
  }
  for (const [i, [ref, stream]] of candidates.entries()) {
    onProgress?.(i / Math.max(1, candidates.length));
    stats.examined++;
    const dict = stream.dict;
    try {
      if (stream.contents.length < MIN_BYTES) continue;
      if (dict.lookup(PDFName.of('ImageMask'))?.toString() === 'true') continue;
      if (dict.has(PDFName.of('Decode')) || dict.has(PDFName.of('Mask'))) continue;
      if (num(dict, 'BitsPerComponent') !== 8) continue;
      const filter = singleFilter(dict);
      if (filter === 'multiple' || (filter !== null && filter !== '/DCTDecode' && filter !== '/FlateDecode')) continue;
      if (filter === '/FlateDecode' && dict.has(PDFName.of('DecodeParms'))) continue;
      const comps = colorComponents(doc, dict);
      if (!comps) continue;
      const w = num(dict, 'Width');
      const h = num(dict, 'Height');
      if (!w || !h) continue;
      const hasSoftMask = dict.has(PDFName.of('SMask'));
      // Un masque doux impose les mêmes dimensions : pas de réduction dans ce cas.
      const k = hasSoftMask ? 1 : Math.min(1, MAX_SIDE / Math.max(w, h));
      if (filter === '/DCTDecode' && k === 1) continue;
      const bitmap = await toBitmap(stream, filter, comps, w, h);
      if (!bitmap) continue;
      const tw = Math.max(1, Math.round(w * k));
      const th = Math.max(1, Math.round(h * k));
      const canvas = document.createElement('canvas');
      canvas.width = tw;
      canvas.height = th;
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, tw, th);
      if ('close' in bitmap) bitmap.close();
      const jpeg = await canvasToJpeg(canvas);
      if (!jpeg || jpeg.length > stream.contents.length * 0.85) continue;
      const newDict = doc.context.obj({
        Type: 'XObject',
        Subtype: 'Image',
        Width: tw,
        Height: th,
        BitsPerComponent: 8,
        ColorSpace: 'DeviceRGB',
        Filter: 'DCTDecode',
        Length: jpeg.length,
      });
      const smask = dict.get(PDFName.of('SMask'));
      if (smask) newDict.set(PDFName.of('SMask'), smask);
      const interpolate = dict.get(PDFName.of('Interpolate'));
      if (interpolate) newDict.set(PDFName.of('Interpolate'), interpolate);
      doc.context.assign(ref, PDFRawStream.of(newDict, jpeg));
      stats.recompressed++;
      stats.savedBytes += stream.contents.length - jpeg.length;
    } catch {
      // Image laissée telle quelle.
    }
    // Rend la main au navigateur entre deux images.
    await new Promise((r) => setTimeout(r, 0));
  }
  onProgress?.(1);
  return stats;
}
