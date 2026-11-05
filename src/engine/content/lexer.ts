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

/** Classes de caractères : 1 = blanc, 2 = délimiteur. Table plutôt que Set : un accès par octet. */
const CLASS = new Uint8Array(256);
for (const c of [0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]) CLASS[c] = 1;
for (const c of [0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]) CLASS[c] = 2;

const isWs = (c: number) => CLASS[c] === 1;
const isDelim = (c: number) => CLASS[c] === 2;
const isRegular = (c: number) => CLASS[c] === 0;

function hexVal(c: number): number {
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x41 && c <= 0x46) return c - 0x37;
  if (c >= 0x61 && c <= 0x66) return c - 0x57;
  return -1;
}

/** Opérateurs courts internés : pas de nouvelle chaîne à chaque opération. */
const OP_CACHE = new Map<number, string>();

const NO_KEYWORD = Symbol('operand');

export class ContentLexer {
  pos = 0;
  /** Mot-clé lu par le dernier `readValue` qui n'a pas produit d'opérande. */
  keyword = '';
  constructor(private readonly data: Uint8Array) {}

  skipWsAndComments(): void {
    const d = this.data;
    const n = d.length;
    let p = this.pos;
    while (p < n) {
      const c = d[p];
      if (CLASS[c] === 1) p++;
      else if (c === 0x25) {
        while (p < n && d[p] !== 0x0a && d[p] !== 0x0d) p++;
      } else break;
    }
    this.pos = p;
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

  /**
   * Lit un mot régulier : nombre (décodé sans chaîne intermédiaire), booléen,
   * null, ou mot-clé d'opérateur (renvoie NO_KEYWORD et le range dans `keyword`).
   */
  private readRegular(): Operand | typeof NO_KEYWORD {
    const d = this.data;
    const n = d.length;
    const start = this.pos;
    let p = start;
    const c0 = d[p];
    if ((c0 >= 0x30 && c0 <= 0x39) || c0 === 0x2d || c0 === 0x2b || c0 === 0x2e) {
      let neg = false;
      if (c0 === 0x2d || c0 === 0x2b) {
        neg = c0 === 0x2d;
        p++;
      }
      let int = 0;
      let digits = 0;
      while (p < n && d[p] >= 0x30 && d[p] <= 0x39) {
        int = int * 10 + (d[p] - 0x30);
        p++;
        digits++;
      }
      let frac = 0;
      let scale = 1;
      if (p < n && d[p] === 0x2e) {
        p++;
        while (p < n && d[p] >= 0x30 && d[p] <= 0x39) {
          frac = frac * 10 + (d[p] - 0x30);
          scale *= 10;
          p++;
          digits++;
        }
      }
      if (digits > 0 && (p >= n || !isRegular(d[p]))) {
        this.pos = p;
        const v = scale === 1 ? int : int + frac / scale;
        return neg ? -v : v;
      }
      p = start;
    }
    while (p < n && isRegular(d[p])) p++;
    this.pos = p;
    const len = p - start;
    if (len <= 3) {
      const key = len | (d[start] << 8) | ((len > 1 ? d[start + 1] : 0) << 16) | ((len > 2 ? d[start + 2] : 0) << 24);
      let op = OP_CACHE.get(key);
      if (op === undefined) {
        op = '';
        for (let i = start; i < p; i++) op += String.fromCharCode(d[i]);
        OP_CACHE.set(key, op);
      }
      this.keyword = op;
      return NO_KEYWORD;
    }
    let word = '';
    for (let i = start; i < p; i++) word += String.fromCharCode(d[i]);
    if (word === 'true') return true;
    if (word === 'false') return false;
    if (word === 'null') return null;
    this.keyword = word;
    return NO_KEYWORD;
  }

  /** Lit une valeur ; NO_KEYWORD si le jeton est un mot-clé (voir `keyword`), undefined en fin de flux. */
  readValue(): Operand | typeof NO_KEYWORD | undefined {
    for (;;) {
      this.skipWsAndComments();
      const d = this.data;
      if (this.pos >= d.length) return undefined;
      const c = d[this.pos];
      if (CLASS[c] === 0) return this.readRegular();
      if (c === 0x28) return this.readLiteralString();
      if (c === 0x3c) {
        if (d[this.pos + 1] === 0x3c) {
          this.pos += 2;
          return this.readDict();
        }
        return this.readHexString();
      }
      if (c === 0x2f) return this.readName();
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
          const v = this.readValue();
          if (v === undefined) break;
          if (v !== NO_KEYWORD) arr.push(v);
          // Mot-clé inattendu dans un tableau : ignoré.
        }
        return arr;
      }
      // Délimiteur isolé (]) } >) : ignoré.
      this.pos++;
    }
  }

  /** Compatibilité : lit un objet opérande, ou renvoie un mot-clé d'opérateur. */
  readToken(): { operand: Operand } | { keyword: string } | null {
    const v = this.readValue();
    if (v === undefined) return null;
    if (v === NO_KEYWORD) return { keyword: this.keyword };
    return { operand: v };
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
      const key = this.readValue();
      if (key === undefined) break;
      if (key === NO_KEYWORD || typeof key !== 'object' || key === null || Array.isArray(key) || key.kind !== 'name') continue;
      const value = this.readValue();
      if (value === undefined) break;
      entries.set(key.value, value === NO_KEYWORD ? null : value);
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

/**
 * Parcourt un flux de contenu opération par opération, sans conserver les
 * opérations : `operands` est un tableau réutilisé (à ne pas retenir après
 * le rappel). Conçu pour les flux de plusieurs dizaines de Mo (plans CAO).
 */
export function scanContent(data: Uint8Array, visit: (op: string, operands: Operand[], start: number, end: number) => void): void {
  const lexer = new ContentLexer(data);
  const operands: Operand[] = [];
  let start = -1;
  for (;;) {
    lexer.skipWsAndComments();
    const tokenStart = lexer.pos;
    const v = lexer.readValue();
    if (v === undefined) break;
    if (start < 0) start = tokenStart;
    if (v !== NO_KEYWORD) {
      operands.push(v);
      continue;
    }
    const op = lexer.keyword;
    if (op === 'BI') {
      // Image en ligne : dictionnaire jusqu'à ID, puis données binaires jusqu'à EI.
      const dict = new Map<string, Operand>();
      for (;;) {
        const k = lexer.readValue();
        if (k === undefined) break;
        if (k === NO_KEYWORD) {
          if (lexer.keyword === 'ID') break;
          continue;
        }
        if (k && typeof k === 'object' && !Array.isArray(k) && k.kind === 'name') {
          const val = lexer.readValue();
          if (val !== undefined && val !== NO_KEYWORD) dict.set(k.value, val);
        }
      }
      lexer.skipInlineImageData();
      operands.length = 0;
      operands.push({ kind: 'dict', entries: dict });
      visit('BI', operands, start, lexer.pos);
    } else {
      visit(op, operands, start, lexer.pos);
    }
    operands.length = 0;
    start = -1;
  }
}

/** Découpe un flux de contenu en opérations (conserve tout : petits flux et tests). */
export function parseContent(data: Uint8Array): ContentOp[] {
  const ops: ContentOp[] = [];
  scanContent(data, (op, operands, start, end) => ops.push({ op, operands: operands.slice(), start, end }));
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
