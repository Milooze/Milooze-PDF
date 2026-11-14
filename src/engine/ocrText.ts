/**
 * Blocs de texte d'une page scannée : la page n'a pas de couche texte, les
 * mots reconnus par l'OCR (tesseract.js) sont convertis en fragments puis
 * regroupés en lignes et en blocs par le même moteur que le texte natif.
 * Un bloc OCR s'édite comme un autre ; comme il n'y a aucun glyphe à effacer
 * dans le flux, un aplat de la couleur du papier recouvre l'image.
 */
import { create } from "zustand";
import { ocrSourcePage, type OcrWord } from "@/export/ocr";
import { toast } from "@/state/toastStore";
import {
  groupBlocks,
  groupLines,
  type PageText,
  type TextFragment,
} from "./text";

/** Décalage des indices de fragments OCR (jamais confondus avec ceux de pdf.js). */
export const OCR_INDEX_BASE = 1_000_000;
export const OCR_FONT = "ocr";

/** Lettres qui montent jusqu'à la ligne des capitales / des hampes (ni « t », ni « i » : point). */
const CAPS = /[A-ZÀ-Ý0-9bdfhkl]/;
/** Lettres sans hampe ni accent : la boîte s'arrête à la hauteur d'x. */
const X_ONLY = /^[acemnorsuvwxzgjpqy.,:;'-]+$/;
const ACCENTED = /[À-ÿ]/;
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/**
 * Corps estimé d'une ligne reconnue : l'OCR ne donne que des boîtes et une
 * ligne de base, et la boîte d'un mot dépend de ses lettres (points des « i »,
 * accents, jambages). On prend la médiane, sur les mots sans accent qui ont
 * une capitale ou une hampe, de la hauteur au-dessus de la ligne de base
 * (≈ 0,72 corps) ; à défaut les mots à hauteur d'x (≈ 0,52 corps) ; à défaut
 * la boîte de la ligne (≈ 0,8 corps, accents compris).
 */
export function lineFontSize(words: OcrWord[]): number {
  const above = (w: OcrWord) => Math.max(0.5, w.baseline - w.y);
  const caps = words.filter((w) => CAPS.test(w.text) && !ACCENTED.test(w.text));
  let size: number;
  if (caps.length) size = median(caps.map(above)) / 0.72;
  else {
    const xOnly = words.filter((w) => X_ONLY.test(w.text));
    if (xOnly.length) size = median(xOnly.map(above)) / 0.52;
    else {
      const top = words.find((w) => w.lineTop !== undefined)?.lineTop;
      size =
        top !== undefined
          ? (median(words.map((w) => w.baseline)) - top) / 0.8
          : median(words.map(above)) / 0.65;
    }
  }
  return Math.round(Math.min(200, Math.max(3, size)) * 10) / 10;
}

/** Corps estimé d'un mot isolé (même règle, sur un seul mot). */
export function estimateFontSize(w: OcrWord): number {
  return lineFontSize([w]);
}

/** Mots regroupés par ligne reconnue (boîte de ligne, sinon ligne de base proche). */
function wordLines(words: OcrWord[]): OcrWord[][] {
  const lines: OcrWord[][] = [];
  const byKey = new Map<string, OcrWord[]>();
  for (const w of words) {
    if (w.lineTop !== undefined && w.lineBottom !== undefined) {
      const key = `${Math.round(w.lineTop * 10)}:${Math.round(
        w.lineBottom * 10
      )}`;
      let line = byKey.get(key);
      if (!line) {
        line = [];
        byKey.set(key, line);
        lines.push(line);
      }
      line.push(w);
      continue;
    }
    const line = lines.find(
      (l) =>
        l[0].lineTop === undefined &&
        Math.abs(l[0].baseline - w.baseline) < Math.max(1, l[0].h) * 0.3
    );
    if (line) line.push(w);
    else lines.push([w]);
  }
  return lines;
}

/** Fragments à la façon de pdf.js, à partir des mots reconnus. */
export function fragmentsFromOcr(words: OcrWord[]): TextFragment[] {
  const usable = words.filter((w) => w.text.trim() && w.w > 0 && w.h > 0);
  const sizeOf = new Map<OcrWord, number>();
  const baselineOf = new Map<OcrWord, number>();
  for (const line of wordLines(usable)) {
    const size = lineFontSize(line);
    // Une ligne du modèle est horizontale : ligne de base commune (médiane) aux mots de la ligne.
    const baseline = median(line.map((w) => w.baseline));
    for (const w of line) {
      sizeOf.set(w, size);
      baselineOf.set(w, baseline);
    }
  }
  return usable.map((w, i) => {
    const size = sizeOf.get(w) ?? estimateFontSize(w);
    const baseline = baselineOf.get(w) ?? w.baseline;
    return {
      index: OCR_INDEX_BASE + i,
      str: w.text,
      x: w.x,
      top: w.y,
      w: w.w,
      h: w.h,
      baseline,
      size,
      fontName: OCR_FONT,
      genericFamily: "sans-serif",
    };
  });
}

export function pageTextFromOcr(words: OcrWord[]): PageText {
  const fragments = fragmentsFromOcr(words);
  const lines = groupLines(fragments);
  const blocks = groupBlocks(lines, fragments);
  return {
    fragments,
    lines,
    blocks,
    charCount: fragments.reduce((n, f) => n + f.str.trim().length, 0),
  };
}

/* ------------------------------------------------------------------ */
/* Reconnaissance à la demande                                         */
/* ------------------------------------------------------------------ */

export const ocrKey = (sourceId: string, index: number) =>
  `${sourceId}:${index}`;

interface OcrState {
  /** Texte reconnu par page source. */
  pages: Record<string, PageText>;
  /** Pages en cours de reconnaissance. */
  running: Record<string, boolean>;
  /** Pages déjà proposées à l'utilisateur (un seul rappel). */
  offered: Record<string, boolean>;
}

export const useOcrText = create<OcrState>()(() => ({
  pages: {},
  running: {},
  offered: {},
}));

export function markOcrOffered(sourceId: string, index: number): boolean {
  const key = ocrKey(sourceId, index);
  if (useOcrText.getState().offered[key]) return false;
  useOcrText.setState((s) => ({ offered: { ...s.offered, [key]: true } }));
  return true;
}

/**
 * Reconnaît le texte d'une page source et publie ses blocs. Renvoie le texte
 * (vide si rien n'a été reconnu).
 */
export async function recognizePageText(
  sourceId: string,
  index: number,
  lang: string
): Promise<PageText> {
  const key = ocrKey(sourceId, index);
  const existing = useOcrText.getState().pages[key];
  if (existing) return existing;
  if (useOcrText.getState().running[key]) {
    await new Promise<void>((resolve) => {
      const unsub = useOcrText.subscribe((s) => {
        if (!s.running[key]) {
          unsub();
          resolve();
        }
      });
    });
    return (
      useOcrText.getState().pages[key] ?? {
        fragments: [],
        lines: [],
        blocks: [],
        charCount: 0,
      }
    );
  }
  useOcrText.setState((s) => ({ running: { ...s.running, [key]: true } }));
  const id = toast.loading(
    "Reconnaissance du texte",
    `Page ${index + 1} : lecture de l’image…`
  );
  try {
    const words = await ocrSourcePage(sourceId, index, lang, (status, p) => {
      toast.update(id, {
        description: /load|initiali/i.test(status)
          ? "Chargement du moteur OCR…"
          : `Page ${index + 1} : lecture de l’image…`,
        progress: p,
      });
    });
    const text = pageTextFromOcr(words);
    if (typeof localStorage !== 'undefined' && localStorage.getItem('mz-debug-ocr')) {
      // Diagnostic : mots reconnus (confiance, boîte) et lignes obtenues.
      console.debug('[ocr] mots', JSON.stringify(words.map((w) => [w.text, Math.round(w.confidence), Math.round(w.x), Math.round(w.baseline), Math.round(w.lineTop ?? -1)])));
      console.debug('[ocr] lignes', JSON.stringify(text.lines.map((l) => [l.text, Math.round(l.baseline), l.size])));
    }
    useOcrText.setState((s) => ({ pages: { ...s.pages, [key]: text } }));
    if (text.blocks.length)
      toast.update(id, {
        kind: "success",
        title: "Texte reconnu",
        description: `${text.blocks.length} bloc${
          text.blocks.length > 1 ? "s" : ""
        } modifiable${
          text.blocks.length > 1 ? "s" : ""
        } : cliquez sur un texte pour le corriger.`,
        progress: undefined,
      });
    else
      toast.update(id, {
        kind: "warning",
        title: "Aucun texte reconnu",
        description: "L’image ne contient pas de texte lisible.",
        progress: undefined,
      });
    return text;
  } catch (err) {
    toast.update(id, {
      kind: "error",
      title: "Reconnaissance impossible",
      description: err instanceof Error ? err.message : String(err),
      progress: undefined,
    });
    throw err;
  } finally {
    useOcrText.setState((s) => {
      const running = { ...s.running };
      delete running[key];
      return { running };
    });
  }
}
