import { ContextMenu as C } from 'radix-ui';
import { CheckCircle2, CircleDashed, Copy, FileOutput, FilePlus2, RotateCcw, RotateCw, Trash2, TriangleAlert } from 'lucide-react';
import { useUiStore } from '@/state/uiStore';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { rotatePages, setPageStatus } from '@/state/commands';
import { useDoc } from '@/state/documentStore';
import { deletePagesWithUndo, duplicatePagesWithFeedback } from '@/state/pageActions';
import { insertBlankPage } from '@/state/commands';
import { Kbd } from '@/components/ui/Kbd';

const itemCls =
  'flex h-8 cursor-default items-center gap-2.5 rounded-md px-2 text-[13px] outline-none select-none data-[disabled]:opacity-40 data-[highlighted]:bg-hover';

function Item({ icon, children, onSelect, danger, shortcut, disabled }: { icon: ReactNode; children: ReactNode; onSelect: () => void; danger?: boolean; shortcut?: string; disabled?: boolean }) {
  return (
    <C.Item className={cn(itemCls, danger && 'text-danger')} onSelect={onSelect} disabled={disabled}>
      <span className={cn('flex size-4 items-center justify-center text-fg-muted', danger && 'text-danger')}>{icon}</span>
      <span className="flex-1">{children}</span>
      {shortcut && <Kbd keys={shortcut} />}
    </C.Item>
  );
}

/** Menu contextuel d'une ou plusieurs pages (navigateur, grille). */
export function PageContextMenu({ pageIds, children }: { pageIds: string[]; children: ReactNode }) {
  const doc = useDoc();
  const count = pageIds.length;
  const index = doc?.pages.findIndex((p) => p.id === pageIds[pageIds.length - 1]) ?? -1;
  const label = count > 1 ? ` (${count})` : '';
  return (
    <C.Root>
      <C.Trigger asChild>{children}</C.Trigger>
      <C.Portal>
        <C.Content className="mz-pop z-[90] min-w-[220px] rounded-lg bg-elevated p-1 text-fg data-[state=open]:animate-[mz-menu-in_150ms_var(--ease-out-soft)]">
          <Item icon={<RotateCw className="size-3.5" />} onSelect={() => rotatePages(pageIds, 90)} shortcut="R">
            Rotation horaire{label}
          </Item>
          <Item icon={<RotateCcw className="size-3.5" />} onSelect={() => rotatePages(pageIds, -90)} shortcut="Shift+R">
            Rotation antihoraire{label}
          </Item>
          <Item icon={<Copy className="size-3.5" />} onSelect={() => duplicatePagesWithFeedback(pageIds)}>
            Dupliquer{label}
          </Item>
          <Item icon={<FilePlus2 className="size-3.5" />} onSelect={() => insertBlankPage(index + 1)}>
            Insérer une page vierge après
          </Item>
          <Item
            icon={<FileOutput className="size-3.5" />}
            disabled={!doc}
            onSelect={() => doc && useUiStore.getState().openExportFor(pageIds.map((id) => doc.pages.findIndex((p) => p.id === id)).filter((i) => i >= 0))}
          >
            Extraire en PDF{label}…
          </Item>
          <C.Separator className="-mx-1 my-1 h-px bg-line" />
          <C.Label className="px-2 pt-1 pb-1 text-[11px] font-medium tracking-wide text-fg-subtle uppercase">Statut de relecture</C.Label>
          <Item icon={<CircleDashed className="size-3.5" />} onSelect={() => setPageStatus(pageIds, 'draft')}>
            Brouillon
          </Item>
          <Item icon={<TriangleAlert className="size-3.5 text-warning" />} onSelect={() => setPageStatus(pageIds, 'review')}>
            À réviser
          </Item>
          <Item icon={<CheckCircle2 className="size-3.5 text-success" />} onSelect={() => setPageStatus(pageIds, 'approved')}>
            Approuvée
          </Item>
          <C.Separator className="-mx-1 my-1 h-px bg-line" />
          <Item icon={<Trash2 className="size-3.5" />} danger disabled={!doc || count >= doc.pages.length} onSelect={() => deletePagesWithUndo(pageIds)} shortcut="Del">
            Supprimer{label}
          </Item>
        </C.Content>
      </C.Portal>
    </C.Root>
  );
}
