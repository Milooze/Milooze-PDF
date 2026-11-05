/**
 * Partage système (Web Share API niveau 2) : envoie le fichier exporté vers
 * une autre application (Mail, Drive, Messages, Fichiers…) sur mobile et sur
 * les navigateurs de bureau qui le permettent.
 */
import { isNativeApp, shareFromDevice } from './native';

export function canShareFile(file: File): boolean {
  if (isNativeApp()) return true;
  try {
    return typeof navigator !== 'undefined' && typeof navigator.share === 'function' && !!navigator.canShare?.({ files: [file] });
  } catch {
    return false;
  }
}

/** Partage un fichier ; renvoie false si l'utilisateur a annulé. */
export async function shareFile(file: File, title?: string): Promise<boolean> {
  if (isNativeApp()) return shareFromDevice(file, file.name, title);
  try {
    await navigator.share({ files: [file], title: title ?? file.name });
    return true;
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') return false;
    throw err;
  }
}
