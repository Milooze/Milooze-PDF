/**
 * Révision de texte assistée par Claude (API Messages) et catalogue des
 * modèles (API Models).
 *
 * Les appels partent directement du navigateur avec la clé API saisie par
 * l'utilisateur (stockée localement, jamais transmise ailleurs qu'à
 * api.anthropic.com).
 */
import Anthropic from '@anthropic-ai/sdk';

import { hintFor, modelInfo, supportsServerFallback, type AiModelInfo } from './models';

const SYSTEM = `Tu es un relecteur-correcteur professionnel qui raffine des documents PDF générés par des assistants IA.
On te donne un bloc de texte extrait d'une page et une consigne de révision.
Règles :
- Réponds UNIQUEMENT avec le texte révisé du bloc, sans guillemets, sans préambule ni commentaire.
- Conserve la langue du texte d'origine et exactement ses sauts de ligne : chaque ligne correspond à une ligne du document (même nombre de lignes, sauf si la consigne demande de restructurer).
- Ne fabrique aucun chiffre, nom ni fait absent du texte ; s'il contient un espace réservé du type [À COMPLÉTER], conserve-le.
- Le bloc doit tenir à peu près dans la même place : n'allonge pas le texte sauf si la consigne le demande.`;

const PAGE_SYSTEM = `Tu es un relecteur-correcteur professionnel qui raffine des documents PDF générés par des assistants IA.
On te donne les blocs de texte d'une page, chacun avec un identifiant, et une consigne de révision.
Règles :
- Ne renvoie que les blocs que la consigne amène réellement à modifier ; ignore les autres.
- Pour chaque bloc modifié, donne le texte complet révisé du bloc et une raison très courte (quelques mots, en français).
- Conserve les sauts de ligne de chaque bloc : une ligne du bloc reste une ligne (\n).
- Conserve la langue, le sens et la longueur approximative de chaque bloc : le texte doit tenir à la même place.
- Ne fabrique aucun chiffre, nom ni fait ; conserve les espaces réservés du type [À COMPLÉTER].
- Ne fusionne ni ne découpe les blocs ; n'invente pas d'identifiant.`;

export class AiError extends Error {
  readonly kind: 'auth' | 'rate' | 'network' | 'refusal' | 'overloaded' | 'bad-request' | 'empty' | 'aborted' | 'unknown';
  constructor(kind: AiError['kind'], message: string) {
    super(message);
    this.name = 'AiError';
    this.kind = kind;
  }
}

interface BaseRequest {
  apiKey: string;
  model: string;
  /** Catalogue connu (capacités du modèle : effort, sorties structurées). */
  catalog?: AiModelInfo[] | null;
  signal?: AbortSignal;
}

export interface ReviseRequest extends BaseRequest {
  text: string;
  instruction: string;
  /** Texte environnant (titre du document, page) pour le contexte. */
  context?: string;
  onDelta?: (partial: string) => void;
}

function client(apiKey: string): Anthropic {
  if (!apiKey.trim()) throw new AiError('auth', 'Aucune clé API configurée.');
  return new Anthropic({ apiKey: apiKey.trim(), dangerouslyAllowBrowser: true, maxRetries: 2 });
}

/** Paramètres communs : effort et repli côté serveur selon le modèle. */
function modelParams(req: BaseRequest) {
  const info = modelInfo(req.model, req.catalog ?? null);
  return {
    model: req.model,
    ...(info.effort ? { output_config: { effort: 'medium' as const } } : {}),
    ...(supportsServerFallback(req.model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
  };
}

function mapError(err: unknown): AiError {
  if (err instanceof AiError) return err;
  if (err instanceof Anthropic.APIUserAbortError) return new AiError('aborted', 'Révision annulée.');
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new AiError('auth', 'Clé API refusée. Vérifiez-la dans les paramètres.');
  }
  if (err instanceof Anthropic.NotFoundError) return new AiError('bad-request', 'Modèle introuvable pour cette clé. Choisissez-en un autre dans les paramètres.');
  if (err instanceof Anthropic.RateLimitError) return new AiError('rate', 'Limite de débit atteinte. Réessayez dans un instant.');
  if (err instanceof Anthropic.BadRequestError) return new AiError('bad-request', `Requête refusée : ${err.message}`);
  if (err instanceof Anthropic.APIConnectionError) return new AiError('network', 'Connexion à l’API Anthropic impossible (réseau ou pare-feu).');
  if (err instanceof Anthropic.InternalServerError) return new AiError('overloaded', 'Service momentanément indisponible. Réessayez.');
  if (err instanceof Anthropic.APIError) return new AiError('unknown', `Erreur API ${err.status ?? ''} : ${err.message}`);
  if (err instanceof Error && err.name === 'AbortError') return new AiError('aborted', 'Révision annulée.');
  return new AiError('unknown', err instanceof Error ? err.message : String(err));
}

function textOf(message: Anthropic.Beta.BetaMessage): string {
  if (message.stop_reason === 'refusal') {
    throw new AiError('refusal', 'Claude a décliné cette demande. Reformulez la consigne.');
  }
  return message.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim();
}

export async function reviseText(req: ReviseRequest): Promise<string> {
  const user = [
    req.context ? `Contexte du document : ${req.context}` : null,
    `Consigne : ${req.instruction.trim()}`,
    'Texte à réviser :',
    '<texte>',
    req.text,
    '</texte>',
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const stream = client(req.apiKey).beta.messages.stream(
      { ...modelParams(req), max_tokens: 16000, system: SYSTEM, messages: [{ role: 'user', content: user }] },
      { signal: req.signal },
    );
    let acc = '';
    stream.on('text', (delta) => {
      acc += delta;
      req.onDelta?.(acc);
    });
    const text = textOf(await stream.finalMessage()).replace(/^<texte>\s*|\s*<\/texte>$/g, '');
    if (!text) throw new AiError('empty', 'La réponse est vide.');
    return text;
  } catch (err) {
    throw mapError(err);
  }
}

/* ------------------------------------------------------------------ */
/* Révision d'une page entière                                         */
/* ------------------------------------------------------------------ */

export interface PageBlockInput {
  id: string;
  text: string;
}

export interface PageRevision {
  id: string;
  text: string;
  reason: string;
}

export interface PageReviewRequest extends BaseRequest {
  blocks: PageBlockInput[];
  instruction: string;
  context?: string;
  /** Progression : nombre de caractères reçus. */
  onProgress?: (received: number) => void;
}

const PAGE_SCHEMA = {
  type: 'object',
  properties: {
    revisions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          text: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['id', 'text', 'reason'],
        additionalProperties: false,
      },
    },
  },
  required: ['revisions'],
  additionalProperties: false,
};

/** Analyse la réponse JSON d'une révision de page (tolère un préambule). */
export function parsePageRevisions(raw: string, known: Set<string>): PageRevision[] {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new AiError('empty', 'Réponse illisible.');
  let data: unknown;
  try {
    data = JSON.parse(raw.slice(start, end + 1));
  } catch {
    throw new AiError('empty', 'Réponse illisible (JSON invalide).');
  }
  const list = (data as { revisions?: unknown }).revisions;
  if (!Array.isArray(list)) throw new AiError('empty', 'Réponse illisible.');
  const seen = new Set<string>();
  const out: PageRevision[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const { id, text, reason } = item as Record<string, unknown>;
    if (typeof id !== 'string' || typeof text !== 'string' || !known.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, text: text.trim(), reason: typeof reason === 'string' ? reason.trim() : '' });
  }
  return out;
}

export async function reviewPage(req: PageReviewRequest): Promise<PageRevision[]> {
  if (!req.blocks.length) return [];
  const info = modelInfo(req.model, req.catalog ?? null);
  const blocks = req.blocks.map((b) => `<bloc id="${b.id}">\n${b.text}\n</bloc>`).join('\n');
  const user = [
    req.context ? `Contexte du document : ${req.context}` : null,
    `Consigne : ${req.instruction.trim()}`,
    'Blocs de la page :',
    blocks,
    info.structured ? null : 'Réponds uniquement avec un objet JSON {"revisions":[{"id":"…","text":"…","reason":"…"}]}.',
  ]
    .filter(Boolean)
    .join('\n');
  const params = modelParams(req);
  try {
    const stream = client(req.apiKey).beta.messages.stream(
      {
        ...params,
        ...(info.structured
          ? { output_config: { ...(params.output_config ?? {}), format: { type: 'json_schema' as const, schema: PAGE_SCHEMA } } }
          : {}),
        max_tokens: 32000,
        system: PAGE_SYSTEM,
        messages: [{ role: 'user', content: user }],
      },
      { signal: req.signal },
    );
    let received = 0;
    stream.on('text', (delta) => {
      received += delta.length;
      req.onProgress?.(received);
    });
    const message = await stream.finalMessage();
    if (message.stop_reason === 'max_tokens') throw new AiError('bad-request', 'La page est trop longue pour une seule révision : révisez-la bloc par bloc.');
    return parsePageRevisions(textOf(message), new Set(req.blocks.map((b) => b.id)));
  } catch (err) {
    throw mapError(err);
  }
}

/* ------------------------------------------------------------------ */
/* Catalogue dynamique                                                 */
/* ------------------------------------------------------------------ */

/** Modèles disponibles pour cette clé (API Models), les plus récents d'abord. */
export async function listModels(apiKey: string, signal?: AbortSignal): Promise<AiModelInfo[]> {
  try {
    const out: AiModelInfo[] = [];
    for await (const m of client(apiKey).models.list({ limit: 100 }, { signal })) {
      if (m.lifecycle === 'retired' || !m.id.startsWith('claude-')) continue;
      const caps = m.capabilities;
      out.push({
        id: m.id,
        label: m.display_name || m.id,
        line: m.line ?? null,
        hint: hintFor(m.line ?? null),
        effort: !!caps?.effort?.supported && !!caps.effort.medium?.supported,
        structured: !!caps?.structured_outputs?.supported,
        contextWindow: m.max_input_tokens ?? null,
        lifecycle: m.lifecycle,
        createdAt: m.created_at || null,
      });
    }
    if (!out.length) throw new AiError('empty', 'Aucun modèle Claude disponible pour cette clé.');
    return out.sort((a, b) => {
      if ((a.lifecycle === 'active') !== (b.lifecycle === 'active')) return a.lifecycle === 'active' ? -1 : 1;
      return (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
    });
  } catch (err) {
    throw mapError(err);
  }
}
