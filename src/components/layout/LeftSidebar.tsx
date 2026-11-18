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
import { GripVertical, PanelLeftClose, Plus, RotateCw, Trash2, Bookmark as BookmarkIcon, ChevronRight, Pencil } from 'lucide-react';
import { memo, useState, type ReactNode } from 'react';
import { PageThumb } from '@/components/canvas/PageThumb';
import { IconButton } from '@/components/ui/Button';
import { cn } from '@/lib/cn';
import { addBookmarkForPage } from '@/state/bookmarkActions';
import { deleteBookmark, movePage, renameBookmark, rotatePages } from '@/state/commands';
import { getPrimarySource, useDoc } from '@/state/documentStore';
import { deletePagesWithUndo } from '@/state/pageActions';
import type { Bookmark, DocumentModel, PageModel } from '@/state/types';
import { useUiStore } from '@/state/uiStore';
import { InsertPageMenu } from './InsertPageMenu';
import { PageBadges } from './PageBadges';
import { PageContextMenu } from './PageContextMenu';

const THUMB_W = 136;

function countBookmarks(list: Bookmark[] | undefined): number {
  return (list ?? []).reduce((n, b) => n + 1 + countBookmarks(b.children), 0);
}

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

/** Signets (plan du document) : aller à, ajouter sur la page affichée, renommer, supprimer. */
function BookmarksPanel({ doc }: { doc: DocumentModel }) {
  const activeId = useUiStore((s) => s.activePageId);
  const [editing, setEditing] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const pageIndex = new Map(doc.pages.map((p, i) => [p.id, i]));
  const bookmarks = doc.bookmarks ?? [];
  const add = async () => {
    const id = await addBookmarkForPage(activeId ?? doc.pages[0]?.id ?? '');
    if (id) setEditing(id);
  };
  const go = (b: Bookmark) => {
    const page = doc.pages.find((p) => p.id === b.pageId);
    if (!page) return;
    if (b.top !== undefined) useUiStore.getState().scrollToRect(page.id, { x: 0, y: b.top, w: page.width, h: 24 });
    else useUiStore.getState().scrollToPage(page.id);
  };
  const row = (b: Bookmark, depth: number): ReactNode => {
    const index = pageIndex.get(b.pageId);
    const hasChildren = !!b.children?.length;
    const open = !collapsed.has(b.id);
    return (
      <div key={b.id}>
        <div
          className={cn('group flex items-center gap-1 rounded-md py-1 pr-1 text-[12px] transition-colors', index === undefined ? 'opacity-50' : 'hover:bg-hover', b.pageId === activeId && 'text-fg')}
          style={{ paddingLeft: 4 + depth * 12 }}
        >
          {hasChildren ? (
            <button
              type="button"
              aria-label={open ? 'Replier' : 'Déplier'}
              className="flex size-4 shrink-0 items-center justify-center rounded text-fg-subtle hover:text-fg"
              onClick={() => setCollapsed((c) => {
                const n = new Set(c);
                if (n.has(b.id)) n.delete(b.id);
                else n.add(b.id);
                return n;
              })}
            >
              <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} />
            </button>
          ) : (
            <BookmarkIcon className="size-3 shrink-0 text-fg-subtle" />
          )}
          {editing === b.id ? (
            <input
              autoFocus
              defaultValue={b.title}
              className="min-w-0 flex-1 rounded border border-accent bg-panel px-1 py-0.5 text-[12px] text-fg outline-none"
              onFocus={(e) => e.target.select()}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                if (e.key === 'Escape') setEditing(null);
              }}
              onBlur={(e) => {
                renameBookmark(b.id, e.target.value);
                setEditing(null);
              }}
            />
          ) : (
            <button type="button" className="min-w-0 flex-1 truncate text-left text-fg-muted group-hover:text-fg" title={b.title} onClick={() => go(b)} onDoubleClick={() => setEditing(b.id)}>
              {b.title}
            </button>
          )}
          {editing !== b.id && (
            <>
              <span className="shrink-0 text-[10.5px] text-fg-subtle tabular-nums group-hover:hidden">{index === undefined ? '—' : index + 1}</span>
              <span className="hidden shrink-0 items-center group-hover:flex">
                <button type="button" aria-label="Renommer le signet" className="flex size-5 items-center justify-center rounded text-fg-subtle hover:bg-hover hover:text-fg" onClick={() => setEditing(b.id)}>
                  <Pencil className="size-3" />
                </button>
                <button type="button" aria-label="Supprimer le signet" className="flex size-5 items-center justify-center rounded text-fg-subtle hover:bg-hover hover:text-danger" onClick={() => deleteBookmark(b.id)}>
                  <Trash2 className="size-3" />
                </button>
              </span>
            </>
          )}
        </div>
        {hasChildren && open && b.children!.map((c) => row(c, depth + 1))}
      </div>
    );
  };
  return (
    <div className="px-1.5 py-2">
      {bookmarks.length ? (
        <>
          {bookmarks.map((b) => row(b, 0))}
          <button type="button" onClick={() => void add()} className="mt-2 flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-[11.5px] text-accent-fg hover:bg-hover">
            <Plus className="size-3.5" /> Signet sur la page {(activeId ? (pageIndex.get(activeId) ?? 0) : 0) + 1}
          </button>
        </>
      ) : (
        <div className="px-2 py-6 text-center">
          <BookmarkIcon className="mx-auto mb-2 size-5 text-fg-subtle" />
          <p className="text-[12px] font-medium text-fg">Aucun signet</p>
          <p className="mt-1 text-[11px] leading-snug text-fg-muted">Ils forment le sommaire cliquable du PDF exporté.</p>
          <button type="button" onClick={() => void add()} className="mx-auto mt-3 flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1.5 text-[11.5px] font-medium text-white hover:opacity-90">
            <Plus className="size-3.5" /> Signet sur cette page
          </button>
        </div>
      )}
    </div>
  );
}

export function LeftSidebar() {
  const doc = useDoc();
  const activeId = useUiStore((s) => s.activePageId);
  const setLeftOpen = useUiStore((s) => s.setLeftOpen);
  const [dragId, setDragId] = useState<string | null>(null);
  const [panel, setPanel] = useState<'pages' | 'bookmarks'>('pages');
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
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-line pr-1.5 pl-1.5">
        <div className="flex items-center gap-0.5" role="tablist">
          {(['pages', 'bookmarks'] as const).map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={panel === id}
              onClick={() => setPanel(id)}
              className={cn('flex items-baseline gap-1 rounded-md px-1.5 py-1 text-[12px] font-semibold transition-colors', panel === id ? 'bg-hover text-fg' : 'text-fg-subtle hover:text-fg')}
            >
              {id === 'pages' ? 'Pages' : 'Signets'}
              <span className="text-[10.5px] font-normal tabular-nums">{id === 'pages' ? doc.pages.length : countBookmarks(doc.bookmarks)}</span>
            </button>
          ))}
        </div>
        <div className="flex items-center">
          {panel === 'pages' && (
            <InsertPageMenu align="start">
              <IconButton label="Insérer des pages" size="sm">
                <Plus className="size-4" />
              </IconButton>
            </InsertPageMenu>
          )}
          <IconButton label="Masquer le panneau" shortcut="[" size="sm" onClick={() => setLeftOpen(false)}>
            <PanelLeftClose className="size-4" />
          </IconButton>
        </div>
      </div>
      {panel === 'bookmarks' && (
        <div className="mz-scroll min-h-0 flex-1 overflow-y-auto">
          <BookmarksPanel doc={doc} />
        </div>
      )}
      <div className={cn('mz-scroll min-h-0 flex-1 overflow-y-auto px-2 py-2', panel !== 'pages' && 'hidden')}>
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
