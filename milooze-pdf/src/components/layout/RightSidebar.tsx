import { AnimatePresence, motion } from 'framer-motion';
import { PanelRightClose } from 'lucide-react';
import { ElementInspector } from '@/components/inspector/ElementInspector';
import { DocumentInspector } from '@/components/inspector/DocumentInspector';
import { PageInspector } from '@/components/inspector/PageInspector';
import { IconButton } from '@/components/ui/Button';
import { cn } from '@/lib/cn';
import { useDoc } from '@/state/documentStore';
import { useUiStore, type InspectorTab } from '@/state/uiStore';

export function RightSidebar({ embedded = false }: { embedded?: boolean } = {}) {
  const doc = useDoc();
  const tab = useUiStore((s) => s.inspectorTab);
  const setTab = useUiStore((s) => s.setInspectorTab);
  const selected = useUiStore((s) => s.selectedElementIds);
  const setRightOpen = useUiStore((s) => s.setRightOpen);
  if (!doc) return null;
  const existing = selected.filter((id) => doc.pages.some((p) => p.elements.some((e) => e.id === id)));
  const effective: InspectorTab = tab === 'element' && !existing.length ? 'page' : tab;
  const tabs: { id: InspectorTab; label: string; disabled?: boolean }[] = [
    { id: 'element', label: 'Élément', disabled: !existing.length },
    { id: 'page', label: 'Page' },
    { id: 'document', label: 'Document' },
  ];
  return (
    <aside className={cn('flex flex-col bg-panel', embedded ? 'h-full w-full' : 'h-full w-[292px] shrink-0 border-l border-line')} aria-label="Inspecteur">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-line pr-1.5 pl-2">
        <div role="tablist" className="flex flex-1 items-center gap-0.5">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={effective === t.id}
              disabled={t.disabled}
              onClick={() => setTab(t.id)}
              className={cn(
                'relative h-7 rounded-md px-2.5 text-[12.5px] font-medium transition-colors disabled:opacity-35',
                effective === t.id ? 'text-fg' : 'text-fg-muted hover:text-fg',
              )}
            >
              {effective === t.id && <motion.span layoutId="inspector-tab" className="absolute inset-0 rounded-md bg-hover" transition={{ type: 'spring', stiffness: 500, damping: 40 }} />}
              <span className="relative">{t.label}</span>
              {t.id === 'element' && existing.length > 1 && <span className="relative ml-1 text-[10.5px] text-fg-subtle">{existing.length}</span>}
            </button>
          ))}
        </div>
        {!embedded && (
          <IconButton label="Masquer le panneau" shortcut="]" size="sm" onClick={() => setRightOpen(false)}>
            <PanelRightClose className="size-4" />
          </IconButton>
        )}
      </div>
      <div className="mz-scroll min-h-0 flex-1 overflow-y-auto">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={effective} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }}>
            {effective === 'element' && <ElementInspector ids={existing} />}
            {effective === 'page' && <PageInspector />}
            {effective === 'document' && <DocumentInspector />}
          </motion.div>
        </AnimatePresence>
      </div>
    </aside>
  );
}
