import { useEffect } from 'react';
import { useDocStore } from '@/state/documentStore';
import { toast } from '@/state/toastStore';

const noticed = new Set<string>();

/** À l'ouverture d'un PDF contenant un formulaire : indique comment le remplir (une fois par fichier). */
export function useFormNotice(): void {
  const sources = useDocStore((s) => s.sources);
  useEffect(() => {
    for (const src of Object.values(sources)) {
      if (!src.info.hasForms || noticed.has(src.id)) continue;
      noticed.add(src.id);
      toast.info('Formulaire à remplir', `« ${src.name} » contient des champs : cliquez dans les zones bleutées pour les remplir. Les valeurs seront écrites dans le PDF exporté.`);
    }
  }, [sources]);
}
