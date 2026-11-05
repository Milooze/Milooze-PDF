/** Détection de l'outil (souvent une IA) ayant produit le PDF, d'après ses métadonnées. */
import type { PdfInfo } from '@/state/types';

const GENERATORS: [RegExp, string][] = [
  [/claude|anthropic/i, 'Claude (Anthropic)'],
  [/chatgpt|openai/i, 'ChatGPT (OpenAI)'],
  [/gemini|bard|google docs/i, 'Google (Gemini / Docs)'],
  [/copilot/i, 'Microsoft Copilot'],
  [/mistral|le chat/i, 'Mistral'],
  [/reportlab/i, 'ReportLab (Python)'],
  [/weasyprint/i, 'WeasyPrint (HTML → PDF)'],
  [/wkhtmltopdf/i, 'wkhtmltopdf'],
  [/headlesschrome|puppeteer|playwright/i, 'Chrome headless'],
  [/skia\/pdf/i, 'Chrome / Skia (impression navigateur)'],
  [/pdf-lib/i, 'pdf-lib'],
  [/pdfkit/i, 'PDFKit'],
  [/jspdf/i, 'jsPDF'],
  [/typst/i, 'Typst'],
  [/xetex|pdftex|luatex|latex/i, 'LaTeX'],
  [/pandoc/i, 'Pandoc'],
  [/microsoft.*word|word for/i, 'Microsoft Word'],
  [/libreoffice|openoffice/i, 'LibreOffice'],
  [/quartz/i, 'macOS Quartz'],
  [/acrobat|adobe pdf library|distiller/i, 'Adobe'],
  [/fpdf|tcpdf|mpdf|dompdf/i, 'PHP (FPDF/TCPDF/Dompdf)'],
  [/itext/i, 'iText'],
  [/pymupdf|mupdf|fitz/i, 'MuPDF / PyMuPDF'],
  [/ghostscript/i, 'Ghostscript'],
];

export function detectGenerator(...fields: (string | null | undefined)[]): string | null {
  const text = fields.filter(Boolean).join(' · ');
  if (!text) return null;
  for (const [re, label] of GENERATORS) if (re.test(text)) return label;
  return null;
}

export function emptyInfo(): PdfInfo {
  return {
    title: null,
    author: null,
    producer: null,
    creator: null,
    pdfVersion: null,
    generator: null,
    outputIntent: null,
    nonEmbeddedFonts: [],
    hasForms: false,
    inspected: false,
  };
}
