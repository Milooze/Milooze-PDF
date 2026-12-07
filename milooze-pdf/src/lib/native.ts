/**
 * Application Android (Capacitor) : la WebView ne gère ni les
 * téléchargements ni le partage Web. Les fichiers exportés sont enregistrés
 * dans Documents/Milooze PDF et partagés par la feuille de partage du système.
 * Les modules natifs ne sont chargés que dans l'application.
 */
import { bytesToBase64 } from './download';

export function isNativeApp(): boolean {
  return !!(window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();
}

async function toBase64(blob: Blob): Promise<string> {
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

const FOLDER = 'Milooze PDF';

/** Enregistre un fichier dans Documents/Milooze PDF ; renvoie son URI. */
export async function saveToDevice(blob: Blob, fileName: string): Promise<string> {
  const { Filesystem, Directory } = await import('@capacitor/filesystem');
  const data = await toBase64(blob);
  try {
    const res = await Filesystem.writeFile({ path: `${FOLDER}/${fileName}`, data, directory: Directory.Documents, recursive: true });
    return res.uri;
  } catch {
    // Stockage partagé refusé (anciens Android) : dossier de l'application.
    const res = await Filesystem.writeFile({ path: `${FOLDER}/${fileName}`, data, directory: Directory.Data, recursive: true });
    return res.uri;
  }
}

/** Ouvre la feuille de partage du système (Mail, Drive, Messages, Fichiers…). */
export async function shareFromDevice(blob: Blob, fileName: string, title?: string): Promise<boolean> {
  const { Filesystem, Directory } = await import('@capacitor/filesystem');
  const { Share } = await import('@capacitor/share');
  const { uri } = await Filesystem.writeFile({ path: `partage/${fileName}`, data: await toBase64(blob), directory: Directory.Cache, recursive: true });
  try {
    await Share.share({ title: title ?? fileName, files: [uri], dialogTitle: 'Partager le fichier' });
    return true;
  } catch (err) {
    if (/cancel/i.test(String((err as Error)?.message ?? err))) return false;
    throw err;
  }
}

/** Lit un fichier reçu par « Ouvrir avec » (URI content:// ou file://). */
export async function readSharedUri(uri: string): Promise<File | null> {
  const { Filesystem } = await import('@capacitor/filesystem');
  try {
    const res = await Filesystem.readFile({ path: uri });
    const data = typeof res.data === 'string' ? Uint8Array.from(atob(res.data), (c) => c.charCodeAt(0)) : new Uint8Array(await res.data.arrayBuffer());
    const raw = decodeURIComponent(uri.split('/').pop() ?? 'document.pdf');
    const name = /\.(pdf|json)$/i.test(raw) ? raw : `${raw || 'document'}.pdf`;
    return new File([data], name, { type: name.endsWith('.json') ? 'application/json' : 'application/pdf' });
  } catch {
    return null;
  }
}

/**
 * Intégration Android : bouton Retour (ferme fenêtres et tiroirs avant de
 * quitter) et PDF ouverts depuis une autre application.
 */
export async function initNativeApp(handlers: { back: () => boolean; openFile: (file: File) => void }): Promise<void> {
  if (!isNativeApp()) return;
  const { App } = await import('@capacitor/app');
  await App.addListener('backButton', ({ canGoBack }) => {
    if (handlers.back()) return;
    if (canGoBack) window.history.back();
    else void App.minimizeApp();
  });
  const open = async (url: string | undefined) => {
    if (!url || !/^(content|file):/i.test(url)) return;
    const file = await readSharedUri(url);
    if (file) handlers.openFile(file);
  };
  await App.addListener('appUrlOpen', (e) => void open(e.url));
  const launch = await App.getLaunchUrl();
  void open(launch?.url);
}
