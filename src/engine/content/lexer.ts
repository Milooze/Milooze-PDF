/**
 * Analyseur lexical des flux de contenu PDF (ISO 32000-1, § 7.8.2).
 *
 * Chaque opération conserve sa plage d'octets d'origine : la réécriture ne
 * touche que les opérateurs modifiés et recopie le reste à l'identique.
 */

export interface PdfName {
  kind: 'name';
  value: string;
}

export interface PdfStringValue {
  kind: 'string';
  bytes: Uint8Array;
}

export interface PdfDictValue {
  kind: 'dict';
  entries: Map<string, Operand>;
}

export type Operand = number | boolean | null | PdfName | PdfStringValue | PdfDictValue | Operand[];

export interface ContentOp {
  op: string;
  operands: Operand[];
  /** Début de la première opérande (ou de l'opérateur). */
  start: number;
  /** Fin de l'opérateur (exclue). */
  end: number;
}

const WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIM = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);

const isWs = (c: number) => WS.has(c);
const isDelim = (c: number) => DELIM.has(c);
const isRegular = (c: number) => !isWs(c) && !isDelim(c);

function hexVal(c: number): number {
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x41 && c <= 0x46) return c - 0x37;
  if (c >= 0x61 && c <= 0x66) return c - 0x57;
  return -1;
}

export class ContentLexer {
  pos = 0;
  constructor(private readonly data: Uint8Array) {}

  skipWsAndComments(): void {
    const d = this.data;
    while (this.pos < d.length) {
      const c = d[this.pos];
      if (isWs(c)) this.pos++;
      else if (c === 0x25) {
        while (this.pos < d.length && d[this.pos] !== 0x0a && d[this.pos] !== 0x0d) this.pos++;
      } else break;
    }
  }

  private readLiteralString(): PdfStringValue {
    const d = this.data;
    this.pos++; // (
    const out: number[] = [];
    let depth = 1;
    while (this.pos < d.length) {
      const c = d[this.pos++];
      if (c === 0x5c) {
        const n = d[this.pos++];
        switch (n) {
          case 0x6e:
            out.push(0x0a);
            break;
          case 0x72:
            out.push(0x0d);
            break;
          case 0x74:
            out.push(0x09);
            break;
          case 0x62:
            out.push(0x08);
            break;
          case 0x66:
            out.push(0x0c);
            break;
          case 0x0d:
            if (d[this.pos] === 0x0a) this.pos++;
            break;
          case 0x0a:
            break;
          default:
            if (n >= 0x30 && n <= 0x37) {
              let v = n - 0x30;
              for (let k = 0; k < 2 && d[this.pos] >= 0x30 && d[this.pos] <= 0x37; k++) v = v * 8 + (d[this.pos++] - 0x30);
              out.push(v & 0xff);
            } else if (n !== undefined) out.push(n);
        }
      } else if (c === 0x28) {
        depth++;
        out.push(c);
      } else if (c === 0x29) {
        depth--;
        if (depth === 0) break;
        out.push(c);
      } else out.push(c);
    }
    return { kind: 'string', bytes: Uint8Array.from(out) };
  }

  private readHexString(): PdfStringValue {
    const d = this.data;
    this.pos++; // <
    const out: number[] = [];
    let hi = -1;
    while (this.pos < d.length && d[this.pos] !== 0x3e) {
      const v = hexVal(d[this.pos++]);
      if (v < 0) continue;
      if (hi < 0) hi = v;
      else {
        out.push((hi << 4) | v);
        hi = -1;
      }
    }
    if (hi >= 0) out.push(hi << 4);
    this.pos++; // >
    return { kind: 'string', bytes: Uint8Array.from(out) };
  }

  private readName(): PdfName {
    const d = this.data;
    this.pos++; // /
    let s = '';
    while (this.pos < d.length && isRegular(d[this.pos])) {
      const c = d[this.pos++];
      if (c === 0x23 && hexVal(d[this.pos]) >= 0 && hexVal(d[this.pos + 1]) >= 0) {
        s += String.fromCharCode((hexVal(d[this.pos]) << 4) | hexVal(d[this.pos + 1]));
        this.pos += 2;
      } else s += String.fromCharCode(c);
    }
    return { kind: 'name', value: s };
  }

  private readRegular(): string {
    const d = this.data;
    const start = this.pos;
    while (this.pos < d.length && isRegular(d[this.pos])) this.pos++;
    let s = '';
    for (let i = start; i < this.pos; i++) s += String.fromCharCode(d[i]);
    return s;
  }

  /** Lit un objet opérande, ou renvoie un mot-clé d'opérateur. */
  readToken(): { operand: Operand } | { keyword: string } | null {
    this.skipWsAndComments();
    const d = this.data;
    if (this.pos >= d.length) return null;
    const c = d[this.pos];
    if (c === 0x28) return { operand: this.readLiteralString() };
    if (c === 0x3c) {
      if (d[this.pos + 1] === 0x3c) {
        this.pos += 2;
        return { operand: this.readDict() };
      }
      return { operand: this.readHexString() };
    }
    if (c === 0x2f) return { operand: this.readName() };
    if (c === 0x5b) {
      this.pos++;
      const arr: Operand[] = [];
      for (;;) {
        this.skipWsAndComments();
        if (this.pos >= d.length) break;
        if (d[this.pos] === 0x5d) {
          this.pos++;
          break;
        }
        const t = this.readToken();
        if (!t) break;
        if ('operand' in t) arr.push(t.operand);
        // Mot-clé inattendu dans un tableau : ignoré.
      }
      return { operand: arr };
    }
    if (c === 0x5d || c === 0x29 || c === 0x7b || c === 0x7d || c === 0x3e) {
      this.pos++;
      return this.readToken();
    }
    const word = this.readRegular();
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) return { operand: parseFloat(word) };
    if (word === 'true') return { operand: true };
    if (word === 'false') return { operand: false };
    if (word === 'null') return { operand: null };
    return { keyword: word };
  }

  private readDict(): PdfDictValue {
    const d = this.data;
    const entries = new Map<string, Operand>();
    for (;;) {
      this.skipWsAndComments();
      if (this.pos >= d.length) break;
      if (d[this.pos] === 0x3e && d[this.pos + 1] === 0x3e) {
        this.pos += 2;
        break;
      }
      const key = this.readToken();
      if (!key) break;
      if (!('operand' in key) || typeof key.operand !== 'object' || key.operand === null || Array.isArray(key.operand) || key.operand.kind !== 'name') continue;
      const value = this.readToken();
      if (!value) break;
      entries.set(key.operand.value, 'operand' in value ? value.operand : null);
    }
    return { kind: 'dict', entries };
  }

  /**
   * Ignore les données d'une image en ligne (après `ID`) jusqu'au `EI` final,
   * délimité par des blancs.
   */
  skipInlineImageData(): void {
    const d = this.data;
    this.pos++; // un blanc après ID
    while (this.pos < d.length - 1) {
      if (d[this.pos] === 0x45 && d[this.pos + 1] === 0x49 && (this.pos === 0 || isWs(d[this.pos - 1])) && (this.pos + 2 >= d.length || isWs(d[this.pos + 2]) || isDelim(d[this.pos + 2]))) {
        this.pos += 2;
        return;
      }
      this.pos++;
    }
    this.pos = d.length;
  }
}

/** Découpe un flux de contenu en opérations. */
export function parseContent(data: Uint8Array): ContentOp[] {
  const lexer = new ContentLexer(data);
  const ops: ContentOp[] = [];
  let operands: Operand[] = [];
  let start = -1;
  for (;;) {
    lexer.skipWsAndComments();
    const tokenStart = lexer.pos;
    const token = lexer.readToken();
    if (!token) break;
    if (start < 0) start = tokenStart;
    if ('operand' in token) {
      operands.push(token.operand);
      continue;
    }
    if (token.keyword === 'BI') {
      // Image en ligne : dictionnaire jusqu'à ID, puis données binaires jusqu'à EI.
      const dict = new Map<string, Operand>();
      for (;;) {
        const t = lexer.readToken();
        if (!t) break;
        if ('keyword' in t) {
          if (t.keyword === 'ID') break;
          continue;
        }
        const key = t.operand;
        if (key && typeof key === 'object' && !Array.isArray(key) && key.kind === 'name') {
          const v = lexer.readToken();
          if (v && 'operand' in v) dict.set(key.value, v.operand);
        }
      }
      lexer.skipInlineImageData();
      ops.push({ op: 'BI', operands: [{ kind: 'dict', entries: dict }], start, end: lexer.pos });
    } else {
      ops.push({ op: token.keyword, operands, start, end: lexer.pos });
    }
    operands = [];
    start = -1;
  }
  return ops;
}

/* ------------------------------------------------------------------ */
/* Sérialisation                                                       */
/* ------------------------------------------------------------------ */

export function hexString(bytes: Uint8Array): string {
  let s = '<';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return `${s}>`;
}

export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const r = Math.round(n * 1000) / 1000;
  return Object.is(r, -0) ? '0' : String(r);
}

export function isName(v: Operand | undefined): v is PdfName {
  return !!v && typeof v === 'object' && !Array.isArray(v) && (v as PdfName).kind === 'name';
}

export function isString(v: Operand | undefined): v is PdfStringValue {
  return !!v && typeof v === 'object' && !Array.isArray(v) && (v as PdfStringValue).kind === 'string';
}

export function num(v: Operand | undefined, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}
