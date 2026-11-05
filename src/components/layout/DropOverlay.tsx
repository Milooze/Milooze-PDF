import { AnimatePresence, motion } from 'framer-motion';
import { FileInput, FileUp, ImagePlus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { useDoc } from '@/state/documentStore';
import { insertImageFile } from '@/state/mediaActions';
import { activePageIndex } from '@/state/pageActions';
import { insertPdfFile, openAnyFile } from '@/state/session';
import { toast } from '@/state/toastStore';

type Zone = 'open' | 'insert';

/** Glisser-déposer global : ouvrir, insérer des pages ou une image. */
export function DropOverlay() {
  const doc = useDoc();
  const [active, setActive] = useState(false);
  const [zone, setZone] = useState<Zone>('open');
  const [kind, setKind] = useState<'pdf' | 'image'>('pdf');
  const depth = useRef(0);

  useEffect(() => {
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current++;
      const item = e.dataTransfer?.items?.[0];
      setKind(item?.type.startsWith('image/') ? 'image' : 'pdf');
      setActive(true);
    };
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setActive(false);
    };
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current = 0;
      setActive(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (!files.length) return;
      const target = (e.target as HTMLElement).closest('[data-drop-zone]')?.getAttribute('data-drop-zone') as Zone | null;
      void handleFiles(files, target ?? 'open');
    };
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('dragover', onOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  const handleFiles = async (files: File[], target: Zone) => {
    const [first, ...rest] = files;
    if (first.type.startsWith('image/')) {
      if (!doc) {
        toast.info('Ouvrez d’abord un PDF', 'Les images se placent sur une page du document.');
        return;
      }
      for (const f of files.filter((x) => x.type.startsWith('image/'))) await insertImageFile(f);
      return;
    }
    if (doc && target === 'insert') {
      let at = activePageIndex() + 1;
      for (const f of files) {
        await insertPdfFile(f, at);
        at += 1;
      }
      return;
    }
    await openAnyFile(first);
    if (rest.length) {
      for (const [k, f] of rest.entries()) await insertPdfFile(f, Number.MAX_SAFE_INTEGER - k);
    }
  };

  const zones: { id: Zone; title: string; text: string; icon: React.ReactNode }[] = doc
    ? [
        { id: 'open', title: 'Ouvrir à la place', text: 'Remplace le document actuel (la session reste récupérable).', icon: <FileUp className="size-5" /> },
        { id: 'insert', title: 'Insérer les pages', text: `Après la page ${activePageIndex() + 1} du document actuel.`, icon: <FileInput className="size-5" /> },
      ]
    : [{ id: 'open', title: 'Ouvrir le PDF', text: 'Plusieurs fichiers : le premier est ouvert, les suivants y sont ajoutés.', icon: <FileUp className="size-5" /> }];

  return (
    <AnimatePresence>
      {active && (
        <motion.div className="fixed inset-0 z-[110] flex items-center justify-center bg-bg/70 p-8 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }}>
          {kind === 'image' ? (
            <div data-drop-zone="open" className="flex h-56 w-full max-w-[520px] flex-col items-center justify-center rounded-2xl border-2 border-dashed border-accent/60 bg-accent-soft text-center">
              <ImagePlus className="mb-3 size-7 text-accent-fg" />
              <p className="text-[15px] font-semibold text-fg">Déposer l’image sur la page active</p>
              <p className="mt-1 text-[12.5px] text-fg-muted">Logo, cachet, signature numérisée…</p>
            </div>
          ) : (
            <div className={cn('grid w-full max-w-[760px] gap-4', zones.length > 1 ? 'grid-cols-2' : 'grid-cols-1')}>
              {zones.map((z) => (
                <div
                  key={z.id}
                  data-drop-zone={z.id}
                  onDragEnter={() => setZone(z.id)}
                  className={cn(
                    'flex h-60 flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 text-center transition-colors duration-150',
                    zone === z.id ? 'border-accent bg-accent-soft' : 'border-line-strong bg-panel/70',
                  )}
                >
                  <div className={cn('pointer-events-none mb-3 flex size-12 items-center justify-center rounded-xl', zone === z.id ? 'bg-accent text-white' : 'bg-subtle text-fg-muted')}>{z.icon}</div>
                  <p className="pointer-events-none text-[15px] font-semibold text-fg">{z.title}</p>
                  <p className="pointer-events-none mt-1 max-w-[260px] text-[12.5px] text-fg-muted">{z.text}</p>
                </div>
              ))}
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
