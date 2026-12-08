/**
 * Application installable (PWA) : service worker hors ligne, fichiers
 * partagés depuis une autre application (Web Share Target), fichiers ouverts
 * avec Milooze PDF depuis le système (File Handling), invite d'installation.
 */
import { create } from 'zustand';
import { closeRevision, useRevision } from '@/state/revisionStore';
import { getDoc, useDocStore } from '@/state/documentStore';
import { insertPdfFile, openAnyFile } from '@/state/session';
import { toast } from '@/state/toastStore';
import { useUiStore } from '@/state/uiStore';
import { initNativeApp, isNativeApp } from '@/lib/native';

const SHARE_CACHE = 'milooze-share';

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface LaunchParams {
  files: { getFile(): Promise<File> }[];
}

export const useInstall = create<{ prompt: InstallPromptEvent | null; installed: boolean }>()(() => ({
  prompt: null,
  installed: typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)').matches,
}));

export async function installApp(): Promise<void> {
  const evt = useInstall.getState().prompt;
  if (!evt) return;
  await evt.prompt();
  const { outcome } = await evt.userChoice;
  useInstall.setState({ prompt: null, installed: outcome === 'accepted' });
}

/** Ouvre le premier fichier ; les PDF suivants sont ajoutés à la suite. */
async function openFiles(files: File[]): Promise<void> {
  const [first, ...rest] = files;
  if (!first) return;
  if (!(await openAnyFile(first))) return;
  for (const f of rest) {
    if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') continue;
    await insertPdfFile(f, getDoc()?.pages.length ?? 0);
  }
  if (rest.length) toast.info(`${files.length} fichiers reçus`, 'Les PDF suivants ont été ajoutés à la fin du document.');
}

async function consumeSharedFiles(): Promise<void> {
  if (typeof caches === 'undefined') return;
  const cache = await caches.open(SHARE_CACHE);
  const files: File[] = [];
  for (const req of await cache.keys()) {
    const res = await cache.match(req);
    await cache.delete(req);
    if (!res) continue;
    const blob = await res.blob();
    const name = decodeURIComponent(res.headers.get('x-file-name') ?? 'document.pdf');
    files.push(new File([blob], name, { type: blob.type || 'application/pdf' }));
  }
  if (!files.length) {
    toast.warning('Aucun fichier reçu', 'Le partage ne contenait pas de PDF lisible.');
    return;
  }
  await openFiles(files);
}

interface DesktopBridge {
  platform: string;
  onOpenFile(cb: (file: { name: string; bytes: Uint8Array }) => void): () => void;
}

/** Application de bureau (Electron) : pont exposé par le preload. */
export function desktopBridge(): DesktopBridge | null {
  return (window as unknown as { miloozeDesktop?: DesktopBridge }).miloozeDesktop ?? null;
}


let started = false;

export function initPwa(): void {
  if (started || typeof window === 'undefined') return;
  started = true;

  // Fichiers ouverts avec l'application de bureau (explorateur, « Ouvrir avec »).
  const desktop = desktopBridge();
  // Nouvelles versions (bureau) : vérification discrète, une fois par jour.
  void import('./desktopUpdate').then((m) => m.scheduleUpdateCheck());
  desktop?.onOpenFile((f) => {
    if (useDocStore.getState().history && !window.confirm(`Ouvrir « ${f.name} » à la place du document actuel ?`)) return;
    void openFiles([new File([f.bytes as Uint8Array<ArrayBuffer>], f.name, { type: /\.pdf$/i.test(f.name) ? 'application/pdf' : 'application/json' })]);
  });

  // Application Android : bouton Retour et PDF ouverts depuis une autre application.
  void initNativeApp({
    back: () => {
      const ui = useUiStore.getState();
      // Fenêtres, tiroirs et menus Radix se ferment sur Échap.
      if (document.querySelector('[role="dialog"], [role="menu"]')) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return true;
      }
      if (ui.editingTextId) {
        (document.activeElement as HTMLElement | null)?.blur();
        return true;
      }
      if (useRevision.getState().reference) {
        closeRevision();
        return true;
      }
      if (ui.diffOpen) {
        ui.setDiffOpen(false);
        return true;
      }
      if (ui.viewMode === 'grid') {
        ui.setViewMode('page');
        return true;
      }
      return false;
    },
    openFile: (file) => {
      if (useDocStore.getState().history && !window.confirm(`Ouvrir « ${file.name} » à la place du document actuel ?`)) return;
      void openFiles([file]);
    },
  });

  // Le service worker ne sert qu'à la version web (les applications embarquent déjà tout).
  if (import.meta.env.PROD && 'serviceWorker' in navigator && !desktop && !isNativeApp()) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('Service worker non enregistré', err));
    });
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    useInstall.setState({ prompt: e as InstallPromptEvent });
  });
  window.addEventListener('appinstalled', () => useInstall.setState({ prompt: null, installed: true }));

  // Fichiers partagés vers l'application (Android : « Partager » → Milooze).
  const url = new URL(window.location.href);
  if (url.searchParams.has('share-target')) {
    url.searchParams.delete('share-target');
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    void consumeSharedFiles();
  }

  // « Ouvrir avec Milooze PDF » (application installée sur ordinateur).
  const launchQueue = (window as unknown as { launchQueue?: { setConsumer(cb: (p: LaunchParams) => void): void } }).launchQueue;
  launchQueue?.setConsumer(async (params) => {
    if (!params.files?.length) return;
    if (useDocStore.getState().history && !window.confirm('Remplacer le document ouvert par le fichier reçu ?')) return;
    const files = await Promise.all(params.files.map((h) => h.getFile()));
    await openFiles(files);
  });
}
