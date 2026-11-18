import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, rectSortingStrategy, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { CheckCircle2, Copy, FileOutput, RotateCcw, RotateCw, Trash2, TriangleAlert, X, ZoomIn, ZoomOut } from 'lucide-react';
import { memo, useState } from 'react';
import { PageBadges } from '@/components/layout/PageBadges';
import { PageContextMenu } from '@/components/layout/PageContextMenu';
import { Button } from '@/components/ui/Button';
import { Slider } from '@/components/ui/Field';
import { cn } from '@/lib/cn';
import { formatPageSize } from '@/lib/format';
import { movePages, rotatePages, setPageStatus } from '@/state/commands';
import { getPrimarySource, useDoc } from '@/state/documentStore';
import { deletePagesWithUndo, duplicatePagesWithFeedback } from '@/state/pageActions';
import { useSettings } from '@/state/settingsStore';
import type { DocumentModel, PageModel } from '@/state/types';
import { useUiStore } from '@/state/uiStore';
import { finalSize } from '@/engine/geometry';
import { useIsMobile } from '@/hooks/useMedia';
import { PageThumb } from './PageThumb';

const GridCard = memo(function GridCard({
  page,
  index,
  doc,
  width,
  selected,
  fileName,
  onSelect,
}: {
  page: PageModel;
  index: number;
  doc: DocumentModel;
  width: number;
  selected: boolean;
  fileName: string;
  onSelect: (e: React.MouseEvent) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: page.id });
  const f = finalSize(page);
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        width: width + 16,
        // Cartes hors écran : ni mise en page ni peinture (grands documents).
        contentVisibility: 'auto',
        containIntrinsicSize: `${width + 16}px ${Math.round(width * (f.h / f.w)) + 52}px`,
      }}
      className={cn('group flex flex-col items-center rounded-xl p-2 transition-colors', isDragging && 'opacity-30', selected ? 'bg-accent-soft' : 'hover:bg-hover')}
      onClick={onSelect}
      onDoubleClick={() => {
        const ui = useUiStore.getState();
        ui.setViewMode('page');
        ui.scrollToPage(page.id);
      }}
      {...attributes}
      {...listeners}
    >
      <div className={cn('overflow-hidden rounded-[3px] shadow-[0_2px_8px_rgb(0_0_0/0.35)] ring-1', selected ? 'ring-2 ring-accent' : 'ring-black/10')}>
        <PageThumb page={page} width={width} pageIndex={index} total={doc.pages.length} branding={doc.branding} docMeta={doc} fileName={fileName} />
      </div>
      <div className="mt-2 flex w-full items-center justify-between gap-2 px-0.5">
        <div className="min-w-0">
          <p className={cn('truncate text-[12px] font-medium', selected ? 'text-accent-fg' : 'text-fg')}>
            Page {index + 1}
            {page.label ? <span className="font-normal text-fg-muted"> · {page.label}</span> : null}
          </p>
          <p className="truncate text-[10.5px] text-fg-subtle">{formatPageSize(f.w, f.h)}</p>
        </div>
        <PageBadges page={page} />
      </div>
    </div>
  );
});

/** Vue grille haute performance : réorganisation, sélection multiple, actions groupées. */
export function GridView() {
  const doc = useDoc();
  const selected = useUiStore((s) => s.selectedPageIds);
  const setSelected = useUiStore((s) => s.setSelectedPages);
  const storedWidth = useSettings((s) => s.gridThumbWidth);
  const setWidth = useSettings((s) => s.setGridThumbWidth);
  const mobile = useIsMobile();
  // Téléphone : deux colonnes qui occupent la largeur de l'écran.
  const width = mobile ? Math.max(110, Math.floor((window.innerWidth - 24 - 12) / 2) - 16) : storedWidth;
  const [dragId, setDragId] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<number | null>(null);
  const sensors = useSensors(
    // Au doigt, appui long avant de déplacer : glisser seul fait défiler.
    useSensor(PointerSensor, { activationConstraint: mobile ? { delay: 280, tolerance: 8 } : { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  if (!doc) return null;
  const fileName = getPrimarySource()?.name ?? '';

  const onSelect = (e: React.MouseEvent, index: number) => {
    const id = doc.pages[index].id;
    if (mobile) {
      // Un tap ouvre la page (la sélection multiple est un geste de bureau).
      const ui = useUiStore.getState();
      ui.setViewMode('page');
      ui.scrollToPage(id);
      return;
    }
    useUiStore.getState().setActivePage(id);
    if (e.shiftKey && anchor !== null) {
      const [a, b] = [Math.min(anchor, index), Math.max(anchor, index)];
      setSelected(doc.pages.slice(a, b + 1).map((p) => p.id));
    } else if (e.metaKey || e.ctrlKey) {
      setSelected(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
      setAnchor(index);
    } else {
      setSelected([id]);
      setAnchor(index);
    }
  };

  const onDragEnd = (e: DragEndEvent) => {
    setDragId(null);
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const ids = selected.includes(String(active.id)) ? selected : [String(active.id)];
    const to = doc.pages.findIndex((p) => p.id === over.id);
    const from = doc.pages.findIndex((p) => p.id === active.id);
    movePages(ids, to > from ? to + 1 : to);
  };

  const dragPage = doc.pages.find((p) => p.id === dragId);
  const sel = selected.filter((id) => doc.pages.some((p) => p.id === id));

  return (
    <div className="flex size-full flex-col">
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-line bg-panel/60 px-3 py-1.5 sm:px-4">
        {sel.length ? (
          <>
            <span className="text-[12.5px] font-medium text-fg">{sel.length} sélectionnée{sel.length > 1 ? 's' : ''}</span>
            <div className="mx-1 h-4 w-px bg-line" />
            <Button size="sm" variant="ghost" icon={<RotateCcw className="size-3.5" />} onClick={() => rotatePages(sel, -90)}>
              Pivoter
            </Button>
            <Button size="sm" variant="ghost" icon={<RotateCw className="size-3.5" />} onClick={() => rotatePages(sel, 90)}>
              Pivoter
            </Button>
            <Button size="sm" variant="ghost" icon={<Copy className="size-3.5" />} onClick={() => duplicatePagesWithFeedback(sel)}>
              Dupliquer
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={<FileOutput className="size-3.5" />}
              onClick={() => useUiStore.getState().openExportFor(sel.map((id) => doc.pages.findIndex((p) => p.id === id)).filter((i) => i >= 0))}
            >
              Extraire
            </Button>
            <Button size="sm" variant="ghost" icon={<CheckCircle2 className="size-3.5 text-success" />} onClick={() => setPageStatus(sel, 'approved')}>
              Approuver
            </Button>
            <Button size="sm" variant="ghost" icon={<TriangleAlert className="size-3.5 text-warning" />} onClick={() => setPageStatus(sel, 'review')}>
              À réviser
            </Button>
            <Button size="sm" variant="ghost" className="text-danger hover:text-danger" icon={<Trash2 className="size-3.5" />} onClick={() => deletePagesWithUndo(sel)}>
              Supprimer
            </Button>
            <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} onClick={() => setSelected([])}>
              Désélectionner
            </Button>
          </>
        ) : mobile ? (
          <span className="text-[12.5px] text-fg-muted">
            Touchez pour ouvrir · <span className="text-fg-subtle">appui long puis glissez pour réorganiser</span>
          </span>
        ) : (
          <span className="text-[12.5px] text-fg-muted">
            Glissez pour réorganiser · <span className="text-fg-subtle">Maj/Ctrl + clic pour une sélection multiple · double-clic pour ouvrir</span>
          </span>
        )}
        <div className={cn('ml-auto w-[180px] items-center gap-2', mobile ? 'hidden' : 'flex')}>
          <ZoomOut className="size-3.5 text-fg-subtle" />
          <Slider value={width} min={120} max={360} step={10} onChange={setWidth} ariaLabel="Taille des vignettes" />
          <ZoomIn className="size-3.5 text-fg-subtle" />
        </div>
      </div>
      <div
        className="mz-scroll mz-workspace-grid min-h-0 flex-1 overflow-y-auto p-3 sm:p-6"
        onClick={(e) => {
          if (e.target === e.currentTarget) setSelected([]);
        }}
      >
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={(e) => setDragId(String(e.active.id))} onDragEnd={onDragEnd} onDragCancel={() => setDragId(null)}>
          <SortableContext items={doc.pages.map((p) => p.id)} strategy={rectSortingStrategy}>
            <div className="flex flex-wrap content-start justify-center gap-3" onClick={(e) => e.target === e.currentTarget && setSelected([])}>
              {doc.pages.map((p, i) => (
                <PageContextMenu key={p.id} pageIds={sel.includes(p.id) ? sel : [p.id]}>
                  <div>
                    <GridCard page={p} index={i} doc={doc} width={width} selected={sel.includes(p.id)} fileName={fileName} onSelect={(e) => onSelect(e, i)} />
                  </div>
                </PageContextMenu>
              ))}
            </div>
          </SortableContext>
          <DragOverlay dropAnimation={{ duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }}>
            {dragPage ? (
              <div className="relative rotate-2 overflow-hidden rounded-[3px] shadow-2xl ring-2 ring-accent">
                <PageThumb page={dragPage} width={width} pageIndex={doc.pages.indexOf(dragPage)} total={doc.pages.length} branding={doc.branding} docMeta={doc} fileName={fileName} />
                {selected.length > 1 && selected.includes(dragPage.id) && (
                  <span className="absolute top-2 right-2 rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-white">{selected.length}</span>
                )}
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      </div>
    </div>
  );
}
