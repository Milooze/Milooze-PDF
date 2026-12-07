/**
 * Catalogue des modèles Claude et consignes rapides de la révision IA (sans
 * dépendance au SDK). La liste statique sert tant que la clé API n'a pas
 * permis d'interroger l'API Models (liste dynamique, voir `catalog.ts`).
 */

export interface AiModelInfo {
  id: string;
  label: string;
  /** Gamme : opus, sonnet, haiku, fable… (null si inconnue). */
  line: string | null;
  hint: string;
  /** Le paramètre `effort` est accepté. */
  effort: boolean;
  /** Sorties structurées (révision de page entière). */
  structured: boolean;
  /** Fenêtre de contexte (jetons), si connue. */
  contextWindow: number | null;
  lifecycle: 'active' | 'deprecated' | 'retired';
  createdAt: string | null;
}

export const DEFAULT_MODEL_ID = 'claude-opus-5-5';

const LINE_HINTS: Record<string, string> = {
  fable: 'Capacité maximale',
  mythos: 'Capacité maximale (accès restreint)',
  opus: 'Qualité maximale',
  sonnet: 'Rapide et précis',
  haiku: 'Très rapide, économique',
};

export function hintFor(line: string | null): string {
  return (line && LINE_HINTS[line]) || 'Modèle Claude';
}

/** Liste de repli : modèles actuels, valable sans appel réseau. */
export const DEFAULT_MODELS: AiModelInfo[] = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', line: 'opus' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', line: 'sonnet' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', line: 'haiku' },
].map((m) => ({ ...m, hint: hintFor(m.line), effort: true, structured: true, contextWindow: 1_000_000, lifecycle: 'active' as const, createdAt: null }));

/**
 * Modèles acceptant le repli côté serveur (`fallbacks: "default"`) en cas de
 * refus des classifieurs de sécurité. Haiku n'en dispose pas.
 */
const SERVER_FALLBACK = new Set(['claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);

export function supportsServerFallback(id: string): boolean {
  return SERVER_FALLBACK.has(id);
}

/** Informations d'un modèle (liste dynamique, sinon repli statique). */
export function modelInfo(id: string, catalog: AiModelInfo[] | null): AiModelInfo {
  return (
    catalog?.find((m) => m.id === id) ??
    DEFAULT_MODELS.find((m) => m.id === id) ?? {
      id,
      label: id,
      line: null,
      hint: hintFor(null),
      effort: false,
      structured: false,
      contextWindow: null,
      lifecycle: 'active',
      createdAt: null,
    }
  );
}

export const QUICK_PROMPTS: { label: string; prompt: string }[] = [
  { label: 'Corriger', prompt: 'Corrige l’orthographe, la grammaire, la ponctuation et la typographie française, sans rien changer d’autre.' },
  { label: 'Retirer les tics d’IA', prompt: 'Supprime les formules typiques d’assistant IA (« En tant qu’IA… », « N’hésitez pas… », « J’espère que… ») et les répétitions, en gardant le fond.' },
  { label: 'Plus formel', prompt: 'Reformule dans un registre professionnel et formel.' },
  { label: 'Raccourcir', prompt: 'Raccourcis d’environ 30 % en conservant toutes les informations importantes.' },
  { label: 'Clarifier', prompt: 'Rends le texte plus clair et plus direct, phrases courtes, vocabulaire précis.' },
];

export const PAGE_REVIEW_PROMPT =
  'Relis la page comme un correcteur professionnel : orthographe, grammaire, typographie française, tournures typiques d’assistant IA et répétitions. Ne modifie que les blocs qui en ont besoin.';
