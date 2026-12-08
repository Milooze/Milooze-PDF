import { useEffect } from 'react';
import { useDocStore } from '@/state/documentStore';
import { saveSessionMeta } from '@/state/persistence';
import { useSettings } from '@/state/settingsStore';

const DEBOUNCE_MS = 900;

/** Autosauvegarde du modèle (les octets PDF sont enregistrés à l'import). */
export function useAutosave(): void {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      timer = null;
      const { history, sources, primarySourceId } = useDocStore.getState();
      if (!history || !useSettings.getState().autosave) return;
      void saveSessionMeta({ doc: history.present, sources: Object.values(sources), primarySourceId }).catch(() => undefined);
    };
    const unsub = useDocStore.subscribe((s, prev) => {
      if (s.revision === prev.revision && s.sources === prev.sources) return;
      if (!s.history) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, DEBOUNCE_MS);
    });
    const onHide = () => {
      if (timer) {
        clearTimeout(timer);
        flush();
      }
    };
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      unsub();
      if (timer) clearTimeout(timer);
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, []);
}
