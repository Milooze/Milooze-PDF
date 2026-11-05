export type PdfErrorCode =
  | 'empty'
  | 'not-pdf'
  | 'too-large'
  | 'corrupt'
  | 'password-cancelled'
  | 'password-invalid'
  | 'unreadable'
  | 'no-pages'
  | 'unknown';

const MESSAGES: Record<PdfErrorCode, { title: string; hint: string }> = {
  empty: { title: 'Fichier vide', hint: 'Le fichier ne contient aucune donnée. Réexportez-le depuis sa source.' },
  'not-pdf': {
    title: 'Ce fichier n’est pas un PDF',
    hint: 'L’en-tête %PDF est introuvable. Vérifiez l’extension ou exportez le document au format PDF.',
  },
  'too-large': {
    title: 'Fichier trop volumineux',
    hint: 'Au-delà de 500 Mo, le navigateur ne peut pas traiter le document de façon fiable.',
  },
  corrupt: {
    title: 'PDF corrompu ou tronqué',
    hint: 'La structure du fichier est invalide (téléchargement interrompu, génération IA incomplète…). Régénérez le PDF ou ouvrez-le dans un autre lecteur pour le réenregistrer.',
  },
  'password-cancelled': { title: 'Ouverture annulée', hint: 'Ce PDF est protégé par un mot de passe.' },
  'password-invalid': { title: 'Mot de passe incorrect', hint: 'Le mot de passe saisi ne permet pas de déchiffrer ce document.' },
  unreadable: { title: 'Lecture impossible', hint: 'Le fichier n’a pas pu être lu depuis le disque.' },
  'no-pages': { title: 'Document sans page', hint: 'Le PDF est valide mais ne contient aucune page affichable.' },
  unknown: { title: 'Erreur inattendue', hint: 'Le moteur PDF a rencontré une erreur non prévue.' },
};

export class PdfError extends Error {
  readonly code: PdfErrorCode;
  readonly title: string;
  readonly hint: string;
  readonly detail?: string;

  constructor(code: PdfErrorCode, detail?: string) {
    const m = MESSAGES[code];
    super(`${m.title}${detail ? ` — ${detail}` : ''}`);
    this.name = 'PdfError';
    this.code = code;
    this.title = m.title;
    this.hint = m.hint;
    this.detail = detail;
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof PdfError) return err.title;
  if (err instanceof Error) return err.message;
  return String(err);
}

/** Traduit une exception pdf.js en PdfError lisible. */
export function classifyPdfjsError(err: unknown): PdfError {
  if (err instanceof PdfError) return err;
  const name = (err as { name?: string })?.name ?? '';
  const message = (err as { message?: string })?.message ?? String(err);
  if (name === 'InvalidPDFException' || /invalid pdf|bad xref|xref|trailer|unexpected end|startxref/i.test(message)) {
    return new PdfError('corrupt', message);
  }
  if (name === 'PasswordException') {
    return new PdfError(/incorrect/i.test(message) ? 'password-invalid' : 'password-cancelled', message);
  }
  if (name === 'MissingPDFException' || name === 'ResponseException') return new PdfError('unreadable', message);
  return new PdfError('unknown', message);
}

const MAX_BYTES = 500 * 1024 * 1024;

/** Validation rapide avant de confier les octets à pdf.js. */
export function validatePdfBytes(bytes: Uint8Array): void {
  if (!bytes.length) throw new PdfError('empty');
  if (bytes.length > MAX_BYTES) throw new PdfError('too-large');
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 1024)));
  if (!head.includes('%PDF-')) throw new PdfError('not-pdf');
  const tail = new TextDecoder('latin1').decode(bytes.subarray(Math.max(0, bytes.length - 2048)));
  if (!/%%EOF/.test(tail) && bytes.length < 256) throw new PdfError('corrupt', 'Fichier tronqué');
}
