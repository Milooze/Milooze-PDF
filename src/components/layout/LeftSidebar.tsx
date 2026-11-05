import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, PanelLeftClose, Plus, RotateCw, Trash2 } from 'lucide-react';
import { memo, useState } from 'react';
import { PageThumb } from '@/components/canvas/PageThumb';
import { IconButton } from '@/components/ui/Button';
import { cn } from '@/lib/cn';
import { movePage, rotatePages } from '@/state/commands';
import { getPrimarySource, useDoc } from '@/state/documentStore';
import { deletePagesWithUndo } from '@/state/pageActions';
import type { DocumentModel, PageModel } from '@/state/types';
import { useUiStore } from '@/state/uiStore';
import { InsertPageMenu } from './InsertPageMenu';
import { PageBadges } from './PageBadges';
import { PageContextMenu } from './PageContextMenu';

const THUMB_W = 136;

const NavItem = memo(function NavItem({
  page,
  index,
  total,
  doc,
  active,
  fileName,
}: {
  page: PageModel;
  index: number;
  total: number;
  doc: DocumentModel;
  active: boolean;
  fileName: string;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: page.id });
  return (
    <PageContextMenu pageIds={[page.id]}>
      <div
        ref={setNodeRef}
        style={{ transform: CSS.Transform.toString(transform), transition }}
        className={cn('group relative flex flex-col items-center rounded-lg px-2 pt-2 pb-1.5 transition-colors', isDragging && 'opacity-30', active ? 'bg-accent-soft' : 'hover:bg-hover')}
        onClick={() => useUiStore.getState().scrollToPage(page.id)}
        {...attributes}
        aria-label={`Page ${index + 1}`}
      >
        <div
          className={cn(
            'relative overflow-hidden rounded-[3px] shadow-[0_1px_3px_rgb(0_0_0/0.35)] ring-1 transition-shadow',
            active ? 'ring-2 ring-accent' : 'ring-black/10',
          )}
          {...listeners}
        >
          <PageThumb page={page} width={THUMB_W} pageIndex={index} total={total} branding={doc.branding} docMeta={doc} fileName={fileName} />
          <div className="absolute top-1 right-1 flex gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
            <button
              type="button"
              aria-label="Rotation horaire"
              onClick={(e) => {
                e.stopPropagation();
                rotatePages([page.id], 90);
              }}
              onPointerDown={(e) => e.stopPropagation()}
              className="flex size-6 items-center justify-center rounded-md bg-black/60 text-white backdrop-blur hover:bg-black/80"
            >
              <RotateCw className="size-3" />
            </button>
            <button
              type="button"
              aria-label="Supprimer la page"
              onClick={(e) => {
                e.stopPropagation();
                deletePagesWithUndo([page.id]);
              }}
              onPointerDown={(e) => e.stopPropagation()}
              className="flex size-6 items-center justify-center rounded-md bg-black/60 text-white backdrop-blur hover:bg-danger"
            >
              <Trash2 className="size-3" />
            </button>
          </div>
        </div>
        <div className="mt-1.5 flex w-full items-center justify-between px-0.5" style={{ maxWidth: THUMB_W }}>
          <span className={cn('flex items-center gap-0.5 text-[11px] font-medium tabular-nums', active ? 'text-accent-fg' : 'text-fg-muted')}>
            <GripVertical className="-ml-1 size-3 cursor-grab text-fg-subtle opacity-0 group-hover:opacity-100" {...listeners} />
            {index + 1}
          </span>
          <PageBadges page={page} />
        </div>
      </div>
    </PageContextMenu>
  );
});

export function LeftSidebar() {
  const doc = useDoc();
  const activeId = useUiStore((s) => s.activePageId);
  const setLeftOpen = useUiStore((s) => s.setLeftOpen);
  const [dragId, setDragId] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  if (!doc) return null;
  const fileName = getPrimarySource()?.name ?? '';
  const dragPage = doc.pages.find((p) => p.id === dragId);

  const onDragEnd = (e: DragEndEvent) => {
    setDragId(null);
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const from = doc.pages.findIndex((p) => p.id === active.id);
    const to = doc.pages.findIndex((p) => p.id === over.id);
    if (from >= 0 && to >= 0) movePage(from, to);
  };

  return (
    <aside className="flex h-full w-[184px] shrink-0 flex-col border-r border-line bg-panel" aria-label="Navigateur de pages">
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-line pr-1.5 pl-3">
        <div className="flex items-baseline gap-1.5">
          <span className="text-[12px] font-semibold text-fg">Pages</span>
          <span className="text-[11px] text-fg-subtle tabular-nums">{doc.pages.length}</span>
        </div>
        <div className="flex items-center">
          <InsertPageMenu align="start">
            <IconButton label="Insérer des pages" size="sm">
              <Plus className="size-4" />
            </IconButton>
          </InsertPageMenu>
          <IconButton label="Masquer le panneau" shortcut="[" size="sm" onClick={() => setLeftOpen(false)}>
            <PanelLeftClose className="size-4" />
          </IconButton>
        </div>
      </div>
      <div className="mz-scroll min-h-0 flex-1 overflow-y-auto px-2 py-2">
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragStart={(e: DragStartEvent) => setDragId(String(e.active.id))}
          onDragEnd={onDragEnd}
          onDragCancel={() => setDragId(null)}
        >
          <SortableContext items={doc.pages.map((p) => p.id)} strategy={verticalListSortingStrategy}>
            <div className="flex flex-col gap-1">
              {doc.pages.map((p, i) => (
                <NavItem key={p.id} page={p} index={i} total={doc.pages.length} doc={doc} active={p.id === activeId} fileName={fileName} />
              ))}
            </div>
          </SortableContext>
          <DragOverlay dropAnimation={{ duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }}>
            {dragPage ? (
              <div className="rotate-2 overflow-hidden rounded-[3px] shadow-2xl ring-2 ring-accent">
                <PageThumb
                  page={dragPage}
                  width={THUMB_W}
                  pageIndex={doc.pages.indexOf(dragPage)}
                  total={doc.pages.length}
                  branding={doc.branding}
                  docMeta={doc}
                  fileName={fileName}
                />
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      </div>
    </aside>
  );
}
