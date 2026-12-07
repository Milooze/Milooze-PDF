import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_MODELS, type AiModelInfo } from '@/ai/models';
import { useSettings } from '@/state/settingsStore';

const MAX_AGE = 24 * 3600 * 1000;

export interface ModelCatalog {
  models: AiModelInfo[];
  /** La liste vient de l'API Models (sinon : liste par défaut). */
  live: boolean;
  fetchedAt: number;
  loading: boolean;
  error: string | null;
  refresh(): void;
}

/**
 * Catalogue des modèles pour la clé API courante : interrogé à l'ouverture
 * (si la liste a plus d'un jour) et après chaque changement de clé.
 */
export function useModelCatalog(active: boolean): ModelCatalog {
  const apiKey = useSettings((s) => s.apiKey);
  const cached = useSettings((s) => s.aiModels);
  const fetchedAt = useSettings((s) => s.aiModelsFetchedAt);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ctrl = useRef<AbortController | null>(null);

  const load = useCallback(async (key: string) => {
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    setLoading(true);
    setError(null);
    try {
      const { listModels } = await import('@/ai/claude');
      const models = await listModels(key, c.signal);
      if (!c.signal.aborted) useSettings.getState().setAiModels(models);
    } catch (err) {
      if (!c.signal.aborted) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (ctrl.current === c) {
        ctrl.current = null;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!active || !apiKey) return;
    if (cached && Date.now() - fetchedAt < MAX_AGE) return;
    // Attend la fin de la saisie de la clé.
    const t = setTimeout(() => void load(apiKey), 700);
    return () => clearTimeout(t);
  }, [active, apiKey, cached, fetchedAt, load]);

  useEffect(() => () => ctrl.current?.abort(), []);

  return {
    models: cached ?? DEFAULT_MODELS,
    live: !!cached,
    fetchedAt,
    loading,
    error,
    refresh: () => apiKey && void load(apiKey),
  };
}
