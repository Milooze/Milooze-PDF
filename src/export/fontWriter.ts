/**
 * Écriture du texte dans le PDF avec nos propres polices Type0 / CIDFontType2.
 *
 * Le texte est mis en forme par HarfBuzz (ligatures, crénage, alternances),
 * les glyphes sont écrits par identifiant (Identity-H, CIDToGIDMap Identity)
 * avec les ajustements de position dans un opérateur TJ. La police est
 * réduite par hb-subset en conservant les identifiants de glyphes, et une
 * table ToUnicode restitue le texte (y compris les ligatures) à la copie et à
 * l'extraction.
 *
 * Ce module remplace l'incorporation de polices de pdf-lib, qui perd le
 * crénage, gère mal les ligatures et s'appuie sur le sous-ensemble défaillant
 * de fontkit.
 */
import {
  PDFArray,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFOperator,
  PDFOperatorNames,
  PDFString,
  beginText,
  endText,
  popGraphicsState,
  pushGraphicsState,
  setCharacterSpacing,
  setFillingRgbColor,
  setFontAndSize,
  setGraphicsState,
  setTextMatrix,
  setTextRenderingMode,
  TextRenderingMode,
  type PDFDocument,
  type PDFPage,
  type PDFRef,
} from 'pdf-lib';
import { subsetFont } from '@/engine/subset';
import { coverText, shapeText, type HbFont, type ShapedGlyph } from '@/engine/typo/harfbuzz';
import { isCffFont } from '@/engine/typo/sfnt';

export interface FontSpec {
  key: string;
  hb: HbFont;
  /** Nom PostScript (sans préfixe de sous-ensemble). */
  psName: string;
  serif: boolean;
  mono: boolean;
  italic: boolean;
}

export interface ShowOptions {
  x: number;
  y: number;
  size: number;
  letterSpacing?: number;
  color?: [number, number, number];
  opacity?: number;
  /** Rotation en degrés (sens trigonométrique, autour de l'origine). */
  rotate?: number;
  /** Texte invisible (couche OCR). */
  invisible?: boolean;
  /** Échelle horizontale (Tz), en pourcentage. */
  horizontalScale?: number;
}

interface Usage {
  spec: FontSpec;
  gids: Set<number>;
  codepoints: Set<number>;
  unicode: Map<number, string>;
  ref?: PDFRef;
  tagged?: string;
}

const hex4 = (n: number) => n.toString(16).padStart(4, '0').toUpperCase();
const fmt = (n: number) => {
  const r = Math.round(n * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
};

function utf16Hex(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) out += hex4(text.charCodeAt(i));
  return out;
}

function readTable(f: HbFont, tag: string): DataView | null {
  const t = f.face.referenceTable(tag);
  return t && t.length ? new DataView(t.buffer, t.byteOffset, t.byteLength) : null;
}

function fontInfo(spec: FontSpec) {
  const f = spec.hb;
  const k = 1000 / f.upem;
  const head = readTable(f, 'head');
  const post = readTable(f, 'post');
  const os2 = readTable(f, 'OS/2');
  const bbox = head
    ? [head.getInt16(36) * k, head.getInt16(38) * k, head.getInt16(40) * k, head.getInt16(42) * k]
    : [-200, -250, 1200, 1000];
  const italicAngle = post ? post.getInt32(4) / 65536 : 0;
  const fixed = post ? post.getUint32(12) !== 0 : spec.mono;
  const capHeight = os2 && os2.getUint16(0) >= 2 && os2.byteLength > 89 ? os2.getInt16(88) * k : f.ascender * k * 0.9;
  let flags = 32;
  if (fixed) flags |= 1;
  if (spec.serif) flags |= 2;
  if (spec.italic || italicAngle !== 0) flags |= 64;
  return { bbox: bbox.map(fmt), italicAngle: fmt(italicAngle), capHeight: fmt(capHeight), ascent: fmt(f.ascender * k), descent: fmt(f.descender * k), flags };
}

function tagFor(seed: string): string {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  let tag = '';
  for (let i = 0; i < 6; i++) {
    tag += String.fromCharCode(65 + ((h >>> (i * 5)) & 31) % 26);
  }
  return tag;
}

function toUnicodeCMap(unicode: Map<number, string>): string {
  const entries = [...unicode.entries()].filter(([, s]) => s.length > 0).sort((a, b) => a[0] - b[0]);
  const blocks: string[] = [];
  for (let i = 0; i < entries.length; i += 100) {
    const chunk = entries.slice(i, i + 100);
    blocks.push(`${chunk.length} beginbfchar\n${chunk.map(([g, s]) => `<${hex4(g)}> <${utf16Hex(s)}>`).join('\n')}\nendbfchar`);
  }
  return [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
    ...blocks,
    'endcmap',
    'CMapName currentdict /CMap defineresource pop',
    'end',
    'end',
  ].join('\n');
}

export class PdfTextWriter {
  private usage = new Map<string, Usage>();
  private shapes = new Map<string, ShapedGlyph[]>();
  private pageFonts = new WeakMap<PDFPage, Map<string, PDFName>>();
  private gsRefs = new Map<number, PDFRef>();
  private pageGs = new WeakMap<PDFPage, Map<number, PDFName>>();
  readonly missing = new Set<string>();

  constructor(private readonly doc: PDFDocument) {}

  private usageFor(spec: FontSpec): Usage {
    let u = this.usage.get(spec.key);
    if (!u) {
      u = { spec, gids: new Set([0]), codepoints: new Set([32, 63]), unicode: new Map() };
      this.usage.set(spec.key, u);
    }
    return u;
  }

  private shaped(spec: FontSpec, text: string, ligatures: boolean): ShapedGlyph[] {
    const key = `${spec.key}|${ligatures ? 1 : 0}|${text}`;
    let g = this.shapes.get(key);
    if (!g) {
      g = shapeText(spec.hb, text, ligatures);
      this.shapes.set(key, g);
    }
    return g;
  }

  /** Texte garanti affichable par la police (caractères absents remplacés). */
  sanitize(spec: FontSpec, text: string): string {
    const { text: clean, missing } = coverText(spec.hb, text);
    for (const ch of missing) this.missing.add(`« ${ch} »`);
    return clean;
  }

  /** Recense un texte avant l'incorporation des polices. */
  prepare(spec: FontSpec, rawText: string, letterSpacing = 0): void {
    const text = this.sanitize(spec, rawText);
    if (!text) return;
    const u = this.usageFor(spec);
    for (const ch of text) u.codepoints.add(ch.codePointAt(0)!);
    const glyphs = this.shaped(spec, text, letterSpacing === 0);
    glyphs.forEach((g, i) => {
      u.gids.add(g.gid);
      if (u.unicode.has(g.gid)) return;
      if (i > 0 && glyphs[i - 1].cluster === g.cluster) return;
      // Fin du groupe : début du groupe suivant (texte de gauche à droite).
      let end = text.length;
      for (let k = i + 1; k < glyphs.length; k++) {
        if (glyphs[k].cluster > g.cluster) {
          end = glyphs[k].cluster;
          break;
        }
      }
      u.unicode.set(g.gid, text.slice(g.cluster, end));
    });
  }

  /** Réduit et incorpore toutes les polices recensées. */
  async embedAll(): Promise<{ fallbacks: string[] }> {
    const ctx = this.doc.context;
    const fallbacks: string[] = [];
    for (const u of this.usage.values()) {
      if (u.ref) continue;
      const { spec } = u;
      let program: Uint8Array;
      try {
        program = await subsetFont(spec.hb.bytes, u.codepoints, { glyphs: u.gids, retainGids: true });
      } catch {
        program = spec.hb.bytes;
        fallbacks.push(spec.psName);
      }
      const info = fontInfo(spec);
      const tagged = `${tagFor(`${spec.key}:${[...u.gids].join(',')}`)}+${spec.psName}`;
      // Contours CFF (police OpenType incorporée réutilisée) : FontFile3 /OpenType.
      const cff = isCffFont(program);
      const fontFile = cff ? ctx.flateStream(program, { Subtype: 'OpenType' }) : ctx.flateStream(program, { Length1: program.length });
      const descriptor = ctx.obj({
        Type: 'FontDescriptor',
        FontName: tagged,
        Flags: info.flags,
        FontBBox: info.bbox,
        ItalicAngle: info.italicAngle,
        Ascent: info.ascent,
        Descent: info.descent,
        CapHeight: info.capHeight,
        StemV: 80,
        [cff ? 'FontFile3' : 'FontFile2']: ctx.register(fontFile),
      });
      const k = 1000 / spec.hb.upem;
      const gids = [...u.gids].sort((a, b) => a - b);
      const w = PDFArray.withContext(ctx);
      for (let i = 0; i < gids.length; ) {
        const start = gids[i];
        const run = PDFArray.withContext(ctx);
        let j = i;
        while (j < gids.length && gids[j] === start + (j - i)) {
          run.push(PDFNumber.of(fmt(spec.hb.font.glyphHAdvance(gids[j]) * k)));
          j++;
        }
        w.push(PDFNumber.of(start));
        w.push(run);
        i = j;
      }
      const cid = ctx.obj({
        Type: 'Font',
        Subtype: 'CIDFontType2',
        BaseFont: tagged,
        CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
        FontDescriptor: ctx.register(descriptor),
        DW: 1000,
        W: w,
        CIDToGIDMap: 'Identity',
      });
      const toUnicode = ctx.flateStream(toUnicodeCMap(u.unicode));
      const type0 = ctx.obj({
        Type: 'Font',
        Subtype: 'Type0',
        BaseFont: tagged,
        Encoding: 'Identity-H',
        DescendantFonts: [ctx.register(cid)],
        ToUnicode: ctx.register(toUnicode),
      });
      u.ref = ctx.register(type0);
      u.tagged = tagged;
    }
    return { fallbacks };
  }

  private fontKey(page: PDFPage, u: Usage): PDFName {
    let map = this.pageFonts.get(page);
    if (!map) {
      map = new Map();
      this.pageFonts.set(page, map);
    }
    let key = map.get(u.spec.key);
    if (!key) {
      key = page.node.newFontDictionary('MzF', u.ref!);
      map.set(u.spec.key, key);
    }
    return key;
  }

  private gsKey(page: PDFPage, opacity: number): PDFName {
    const o = Math.round(opacity * 1000) / 1000;
    let ref = this.gsRefs.get(o);
    if (!ref) {
      ref = this.doc.context.register(this.doc.context.obj({ Type: 'ExtGState', ca: o, CA: o }));
      this.gsRefs.set(o, ref);
    }
    let map = this.pageGs.get(page);
    if (!map) {
      map = new Map();
      this.pageGs.set(page, map);
    }
    let key = map.get(o);
    if (!key) {
      key = page.node.newExtGState('MzGS', ref);
      map.set(o, key);
    }
    return key;
  }

  /** Largeur d'un texte en points (crénage et approche compris). */
  widthOf(spec: FontSpec, text: string, size: number, letterSpacing = 0): number {
    const clean = this.sanitize(spec, text);
    const glyphs = this.shaped(spec, clean, letterSpacing === 0);
    let w = 0;
    for (const g of glyphs) w += g.ax;
    return (w / spec.hb.upem) * size + letterSpacing * glyphs.length;
  }

  /** Écrit une ligne de texte (coordonnées PDF, y vers le haut, ligne de base). */
  show(page: PDFPage, spec: FontSpec, rawText: string, o: ShowOptions): void {
    const text = this.sanitize(spec, rawText);
    if (!text) return;
    const u = this.usage.get(spec.key);
    if (!u?.ref) throw new Error(`Police non incorporée : ${spec.psName}`);
    const letterSpacing = o.letterSpacing ?? 0;
    const glyphs = this.shaped(spec, text, letterSpacing === 0);
    const upem = spec.hb.upem;
    const ctx = this.doc.context;
    const arr = PDFArray.withContext(ctx);
    let run = '';
    let pending = 0;
    const flushRun = () => {
      if (run) arr.push(PDFHexString.of(run));
      run = '';
    };
    const pushAdjust = (n: number) => {
      pending += n;
    };
    const flushAdjust = () => {
      if (Math.abs(pending) > 0.0005) {
        flushRun();
        arr.push(PDFNumber.of(fmt(pending)));
      }
      pending = 0;
    };
    for (const g of glyphs) {
      if (g.dx) pushAdjust((-g.dx * 1000) / upem);
      flushAdjust();
      run += hex4(g.gid);
      if (g.dx) pushAdjust((g.dx * 1000) / upem);
      pushAdjust(((g.nominal - g.ax) * 1000) / upem);
    }
    pending = 0;
    flushRun();

    const ops: PDFOperator[] = [pushGraphicsState()];
    if (o.opacity !== undefined && o.opacity < 1) ops.push(setGraphicsState(this.gsKey(page, o.opacity)));
    const [r, gg, b] = o.color ?? [0, 0, 0];
    ops.push(setFillingRgbColor(r, gg, b), beginText(), setFontAndSize(this.fontKey(page, u), o.size));
    if (letterSpacing) ops.push(setCharacterSpacing(letterSpacing));
    if (o.invisible) ops.push(setTextRenderingMode(TextRenderingMode.Invisible));
    if (o.horizontalScale && o.horizontalScale !== 100) {
      ops.push(PDFOperator.of(PDFOperatorNames.SetTextHorizontalScaling, [PDFNumber.of(fmt(o.horizontalScale))]));
    }
    const a = ((o.rotate ?? 0) * Math.PI) / 180;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    ops.push(setTextMatrix(fmt(cos), fmt(sin), fmt(-sin), fmt(cos), fmt(o.x), fmt(o.y)));
    ops.push(PDFOperator.of(PDFOperatorNames.ShowTextAdjusted, [arr]), endText(), popGraphicsState());
    page.pushOperators(...ops);
  }
}
