/**
 * Application de bureau : nouvelles versions. Le processus principal lit la
 * dernière release publiée ; au démarrage (une fois par jour au plus, si
 * l'option est active) ou à la demande depuis les Paramètres, une nouvelle
 * version est annoncée avec un bouton de téléchargement.
 */
import { toast } from '@/state/toastStore';
import { desktopBridge } from './pwa';

export type UpdateResult =
  | { ok: true; current: string; latest: string; newer: boolean; page: string; download: string | null; publishedAt: string | null }
  | { ok: false; current?: string; reason: 'private' | 'offline' | 'http' | 'unconfigured'; status?: number };

interface UpdateBridge {
  checkForUpdate?(): Promise<UpdateResult>;
  getVersion?(): Promise<string>;
  openExternal?(url: string): Promise<void>;
}

const AUTO_KEY = 'milooze-update-auto';
const LAST_KEY = 'milooze-update-last';
const DAY = 24 * 3600 * 1000;

function bridge(): UpdateBridge | null {
  const b = desktopBridge() as (ReturnType<typeof desktopBridge> & UpdateBridge) | null;
  return b?.checkForUpdate ? b : null;
}

export const canCheckUpdates = () => !!bridge();

export function autoUpdateCheck(): boolean {
  try {
    return localStorage.getItem(AUTO_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setAutoUpdateCheck(on: boolean): void {
  try {
    localStorage.setItem(AUTO_KEY, on ? 'on' : 'off');
  } catch {
    /* préférence non mémorisée */
  }
}

export async function appVersion(): Promise<string | null> {
  return (await bridge()?.getVersion?.().catch(() => null)) ?? null;
}

const REASONS: Record<Exclude<UpdateResult, { ok: true }>['reason'], string> = {
  private: 'La page des versions n’est pas publique : vérifiez manuellement auprès de la personne qui vous a fourni l’application.',
  offline: 'Pas de connexion à Internet (ou délai dépassé).',
  http: 'Le service des versions n’a pas répondu correctement.',
  unconfigured: 'Aucune source de mises à jour n’est configurée pour cette version.',
};

/** Vérifie la dernière version ; `manual` : annonce aussi « à jour » et les échecs. */
export async function checkForUpdate(manual = false): Promise<UpdateResult | null> {
  const b = bridge();
  if (!b?.checkForUpdate) return null;
  const res = await b.checkForUpdate().catch((): UpdateResult => ({ ok: false, reason: 'offline' }));
  try {
    localStorage.setItem(LAST_KEY, String(Date.now()));
  } catch {
    /* ignoré */
  }
  if (res.ok && res.newer) {
    const url = res.download ?? res.page;
    toast.info(`Milooze PDF ${res.latest} est disponible`, `Vous utilisez la version ${res.current}. Téléchargez la nouvelle version puis remplacez l’ancienne.`, {
      label: 'Télécharger',
      run: () => void b.openExternal?.(url),
    });
  } else if (manual && res.ok) toast.success('Milooze PDF est à jour', `Version ${res.current}.`);
  else if (manual && !res.ok) toast.info('Vérification impossible', REASONS[res.reason]);
  return res;
}

/** Au démarrage de l'application de bureau : vérification discrète, une fois par jour. */
export function scheduleUpdateCheck(): void {
  if (!bridge() || !autoUpdateCheck()) return;
  let last = 0;
  try {
    last = Number(localStorage.getItem(LAST_KEY) ?? 0);
  } catch {
    /* ignoré */
  }
  if (Date.now() - last < DAY) return;
  setTimeout(() => void checkForUpdate(false), 8000);
}
