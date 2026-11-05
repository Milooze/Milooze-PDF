import { Cpu, FileText, HardDrive, Lock, Palette, ScanSearch, Sparkles } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { getRenderMemory, onMemoryChange } from '@/engine/render';
import { totalSourceBytes } from '@/engine/pdfjs';
import { Tooltip } from '@/components/ui/Tooltip';
import { cn } from '@/lib/cn';
import { formatBytes, plural } from '@/lib/format';
import { getPrimarySource, useDoc, useDocStore } from '@/state/documentStore';
import { useSettings } from '@/state/settingsStore';
import { useUiStore } from '@/state/uiStore';

function Item({ icon, children, tip, className }: { icon?: ReactNode; children: ReactNode; tip?: ReactNode; className?: string }) {
  const content = (
    <span className={cn('flex h-full items-center gap-1.5 px-2 whitespace-nowrap', className)}>
      {icon && <span className="text-fg-subtle">{icon}</span>}
      {children}
    </span>
  );
  return tip ? (
    <Tooltip content={tip} side="top">
      {content}
    </Tooltip>
  ) : (
    content
  );
}

function useMemoryUsage(): { heap: number | null; render: number } {
  const [state, setState] = useState({ heap: null as number | null, render: getRenderMemory() });
  useEffect(() => {
    const read = () => {
      const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
      setState({ heap: mem ? mem.usedJSHeapSize : null, render: getRenderMemory() });
    };
    read();
    const unsub = onMemoryChange(read);
    const timer = setInterval(read, 2500);
    return () => {
      unsub();
      clearInterval(timer);
    };
  }, []);
  return state;
}

export function StatusBar() {
  const doc = useDoc();
  useDocStore((s) => s.sources);
  const zoom = useUiStore((s) => s.zoom);
  const viewMode = useUiStore((s) => s.viewMode);
  const activeId = useUiStore((s) => s.activePageId);
  const autosave = useSettings((s) => s.autosave);
  const mem = useMemoryUsage();
  const source = getPrimarySource();
  if (!doc || !source) {
    return (
      <footer className="flex h-7 shrink-0 items-center border-t border-line bg-panel px-2 text-[11px] text-fg-subtle">
        <Item>Prêt · déposez un PDF pour commencer</Item>
      </footer>
    );
  }
  const index = Math.max(0, doc.pages.findIndex((p) => p.id === activeId));
  const sourceBytes = totalSourceBytes();
  const profile = source.info.outputIntent ?? 'sRGB IEC 61966-2.1 (implicite)';
  const elements = doc.pages.reduce((n, p) => n + p.elements.length, 0);
  return (
    <footer className="flex h-7 shrink-0 items-center border-t border-line bg-panel text-[11px] text-fg-muted" role="contentinfo">
      <Item icon={<FileText className="size-3" />} tip={`${source.name}${source.info.pdfVersion ? ` · PDF ${source.info.pdfVersion}` : ''}`}>
        {plural(doc.pages.length, 'page', 'pages')}
      </Item>
      <span className="h-3 w-px bg-line" />
      <Item icon={<HardDrive className="size-3" />} tip={`Taille du PDF d’origine (${formatBytes(source.size)}) · total des sources ${formatBytes(sourceBytes)}`}>
        {formatBytes(source.size)}
      </Item>
      {source.info.generator && (
        <>
          <span className="h-3 w-px bg-line" />
          <Item
            icon={<Sparkles className="size-3 text-violet" />}
            tip={`Origine détectée via les métadonnées : ${[source.info.creator, source.info.producer].filter(Boolean).join(' · ')}`}
          >
            {source.info.generator}
          </Item>
        </>
      )}
      {source.encrypted && (
        <>
          <span className="h-3 w-px bg-line" />
          <Item icon={<Lock className="size-3 text-warning" />} tip="Document chiffré : l’export recomposera les pages en images haute résolution.">
            Chiffré
          </Item>
        </>
      )}
      <span className="h-3 w-px bg-line" />
      <Item tip={`${elements} élément(s) ajouté(s) · ${useDocStore.getState().history?.past.length ?? 0} modification(s)`}>
        {elements} élément{elements > 1 ? 's' : ''}
      </Item>

      <div className="ml-auto flex h-full items-center">
        <Item className="text-fg">
          Page {index + 1} / {doc.pages.length}
        </Item>
        <span className="h-3 w-px bg-line" />
        <Item
          icon={<Cpu className="size-3" />}
          tip={`Mémoire JS : ${mem.heap !== null ? formatBytes(mem.heap) : 'non exposée par ce navigateur'} · rendus en cache : ${formatBytes(mem.render)}`}
        >
          {formatBytes((mem.heap ?? 0) + mem.render)}
        </Item>
        <span className="h-3 w-px bg-line" />
        <Item icon={<ScanSearch className="size-3" />} tip="Niveau de zoom">
          {viewMode === 'grid' ? 'Grille' : `${Math.round(zoom * 100)} %`}
        </Item>
        <span className="h-3 w-px bg-line" />
        <Item icon={<Palette className="size-3" />} tip={source.info.outputIntent ? 'Profil de sortie (OutputIntent) du PDF' : 'Aucun OutputIntent : les couleurs sont interprétées en sRGB'}>
          <span className="max-w-[160px] truncate">{profile}</span>
        </Item>
        <span className="h-3 w-px bg-line" />
        <Item tip={autosave ? 'Chaque modification est enregistrée localement (IndexedDB)' : 'Autosauvegarde désactivée dans les paramètres'}>
          <span className={cn('size-1.5 rounded-full', autosave ? 'bg-success' : 'bg-fg-subtle')} />
          {autosave ? 'Autosauvegarde' : 'Sans autosauvegarde'}
        </Item>
      </div>
    </footer>
  );
}
