import { FileInput, FilePlus2, FileText, LayoutTemplate, NotebookPen, ScrollText } from 'lucide-react';
import type { ReactNode } from 'react';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '@/components/ui/Menu';
import { TEMPLATES, type TemplateId } from '@/state/commands';
import { A4, LETTER } from '@/state/factories';
import { insertBlankAfterActive, insertPdfAfterActive, insertTemplateAfterActive } from '@/state/pageActions';

const TEMPLATE_ICONS: Record<TemplateId, ReactNode> = {
  cover: <LayoutTemplate className="size-3.5" />,
  notes: <NotebookPen className="size-3.5" />,
  summary: <ScrollText className="size-3.5" />,
};

export function InsertPageMenu({ children, align = 'end' }: { children: ReactNode; align?: 'start' | 'end' }) {
  return (
    <Menu>
      <MenuTrigger asChild>{children}</MenuTrigger>
      <MenuContent align={align} className="w-[280px]">
        <MenuLabel>Après la page active</MenuLabel>
        <MenuItem icon={<FilePlus2 className="size-3.5" />} onSelect={() => insertBlankAfterActive()} hint="même format">
          Page vierge
        </MenuItem>
        <MenuItem icon={<FileText className="size-3.5" />} onSelect={() => insertBlankAfterActive(A4)} hint="210 × 297">
          Page vierge A4
        </MenuItem>
        <MenuItem icon={<FileText className="size-3.5" />} onSelect={() => insertBlankAfterActive(LETTER)} hint="8,5 × 11 in">
          Page vierge Letter
        </MenuItem>
        <MenuSeparator />
        <MenuLabel>Modèles</MenuLabel>
        {TEMPLATES.map((t) => (
          <MenuItem key={t.id} icon={TEMPLATE_ICONS[t.id]} onSelect={() => insertTemplateAfterActive(t.id)}>
            <span className="block">{t.name}</span>
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuItem icon={<FileInput className="size-3.5" />} onSelect={() => void insertPdfAfterActive()}>
          Pages d’un autre PDF…
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
