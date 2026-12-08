import {
  Columns2,
  Copy,
  Download,
  FileInput,
  FilePlus2,
  FileStack,
  FolderOpen,
  GitCompareArrows,
  Hand,
  Highlighter,
  ImagePlus,
  LayoutGrid,
  Menu,
  MessageSquarePlus,
  MonitorDown,
  Moon,
  MousePointer2,
  PenLine,
  Redo2,
  RotateCw,
  Ruler,
  Save,
  Search,
  Settings2,
  Signature,
  SlidersHorizontal,
  Sparkles,
  Square,
  Stamp,
  Strikethrough,
  Sun,
  Trash2,
  Type,
  Underline,
  Undo2,
  X,
  type LucideIcon,
  Link2,
  ClipboardList,
} from 'lucide-react';
import { openSearch } from '@/state/searchStore';
import { useMemo, useState, type ReactNode } from 'react';
import { redo, undo } from '@/app/actions';
import { installApp, useInstall } from '@/app/pwa';
import { ProposalCard } from '@/components/ai/ProposalCard';
import { PageThumb } from '@/components/canvas/PageThumb';
import { activateTool } from '@/components/canvas/ToolPalette';
import { PageAiSection } from '@/components/inspector/PageInspector';
import { RightSidebar } from '@/components/layout/RightSidebar';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { cn } from '@/lib/cn';
import { useAiStore } from '@/state/aiStore';
import { rotatePages } from '@/state/commands';
import { getPrimarySource, useDoc, useDocStore } from '@/state/documentStore';
import { openFromPicker } from '@/state/fileActions';
import { compareWithRevision } from '@/state/revisionStore';
import { deletePagesWithUndo, duplicatePagesWithFeedback, insertBlankAfterActive, insertPdfAfterActive } from '@/state/pageActions';
import { closeDocument, openSample, saveProjectFile } from '@/state/session';
import { useSettings } from '@/state/settingsStore';
import { useUiStore, type ToolId } from '@/state/uiStore';

type Sheet = 'menu' | 'pages' | 'tools' | 'ai' | 'inspect' | null;

const TOOLS: { id: ToolId; label: string; icon: LucideIcon }[] = [
  { id: 'select', label: 'Sélection', icon: MousePointer2 },
  { id: 'hand', label: 'Main', icon: Hand },
  { id: 'text', label: 'Texte', icon: Type },
  { id: 'shape', label: 'Masque', icon: Square },
  { id: 'measure', label: 'Mesure', icon: Ruler },
  { id: 'link', label: 'Lien', icon: Link2 },
  { id: 'highlight', label: 'Surligner', icon: Highlighter },
  { id: 'underline', label: 'Souligner', icon: Underline },
  { id: 'strike', label: 'Barrer', icon: Strikethrough },
  { id: 'note', label: 'Note', icon: MessageSquarePlus },
  { id: 'stamp', label: 'Tampon', icon: Stamp },
  { id: 'draw', label: 'Dessin', icon: PenLine },
  { id: 'signature', label: 'Signature', icon: Signature },
  { id: 'image', label: 'Image', icon: ImagePlus },
];

/** Barre supérieure compacte : menu, titre, annuler / rétablir, export. */
function MobileTopBar({ onMenu }: { onMenu: () => void }) {
  const doc = useDoc();
  const dirty = useDocStore((s) => s.revision !== s.exportedRevision);
  const openDialog = useUiStore((s) => s.openDialog);
  return (
    <header className="flex h-12 shrink-0 items-center gap-1 border-b border-line bg-panel px-1.5 pt-[env(safe-area-inset-top)] [box-sizing:content-box]">
      <TouchButton label="Menu" onClick={onMenu}>
        <Menu className="size-5" />
      </TouchButton>
      <div className="min-w-0 flex-1 px-1">
        <p className="truncate text-[14px] font-semibold tracking-tight text-fg">{doc?.title ?? 'Milooze PDF'}</p>
        {doc && (
          <p className="truncate text-[10.5px] text-fg-subtle">
            {doc.pages.length} page{doc.pages.length > 1 ? 's' : ''}
            {dirty ? ' · modifications non exportées' : ' · à jour'}
          </p>
        )}
      </div>
      {doc && (
        <>
          <TouchButton label="Rechercher et remplacer" onClick={() => openSearch()}>
            <Search className="size-5" />
          </TouchButton>
          <button
            type="button"
            onClick={() => openDialog('export')}
            className="ml-0.5 flex h-9 items-center gap-1.5 rounded-full bg-accent px-3.5 text-[13px] font-semibold text-white active:brightness-110"
          >
            <Download className="size-4" /> Exporter
          </button>
        </>
      )}
    </header>
  );
}

function TouchButton({ label, onClick, disabled, children, className }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode; className?: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cn('flex size-10 shrink-0 items-center justify-center rounded-full text-fg-muted active:bg-hover disabled:opacity-30', className)}
    >
      {children}
    </button>
  );
}

/**
 * Annuler / rétablir à portée du pouce (bas droit) : sur un écran 19,5:9, la
 * barre supérieure est hors d'atteinte en usage à une main.
 */
function UndoPill() {
  const canUndo = useDocStore((s) => (s.history?.past.length ?? 0) > 0);
  const canRedo = useDocStore((s) => (s.history?.future.length ?? 0) > 0);
  if (!canUndo && !canRedo) return null;
  return (
    <div className="mz-glass pointer-events-auto absolute right-3 bottom-3 z-30 flex items-center gap-0.5 rounded-full border border-line p-0.5 shadow-lg shadow-black/30">
      <TouchButton label="Annuler" onClick={undo} disabled={!canUndo} className="size-11">
        <Undo2 className="size-5" />
      </TouchButton>
      <div className="h-6 w-px bg-line" />
      <TouchButton label="Rétablir" onClick={redo} disabled={!canRedo} className="size-11">
        <Redo2 className="size-5" />
      </TouchButton>
    </div>
  );
}

/** Barre d'outils du pouce, en bas d'écran. */
function ThumbBar({ sheet, setSheet }: { sheet: Sheet; setSheet: (s: Sheet) => void }) {
  const tool = useUiStore((s) => s.tool);
  const selected = useUiStore((s) => s.selectedElementIds.length);
  const pending = useAiStore((s) => s.proposals.length);
  const reviewing = useAiStore((s) => Object.keys(s.reviews).length > 0);
  const diffOpen = useUiStore((s) => s.diffOpen);
  const ToolIcon = TOOLS.find((t) => t.id === tool)?.icon ?? MousePointer2;
  const item = (id: Exclude<Sheet, null> | 'diff', label: string, icon: ReactNode, badge?: ReactNode) => {
    const active = id === 'diff' ? diffOpen : sheet === id;
    return (
      <button
        key={id}
        type="button"
        onClick={() => (id === 'diff' ? useUiStore.getState().setDiffOpen(!diffOpen) : setSheet(sheet === id ? null : id))}
        className={cn('relative flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[10.5px] font-medium transition-colors', active ? 'text-accent-fg' : 'text-fg-muted active:bg-hover')}
        aria-pressed={active}
      >
        <span className={cn('flex h-7 w-12 items-center justify-center rounded-full transition-colors', active && 'bg-accent-soft')}>{icon}</span>
        <span className="truncate">{label}</span>
        {badge}
      </button>
    );
  };
  const dot = (n: number | boolean, color = 'bg-violet') =>
    n ? (
      <span className={cn('absolute top-0.5 left-1/2 ml-2.5 flex min-w-4 items-center justify-center rounded-full px-1 text-[9.5px] leading-4 font-bold text-white', color)}>
        {typeof n === 'number' ? n : ''}
      </span>
    ) : null;
  return (
    <nav
      className="flex shrink-0 items-stretch gap-0.5 border-t border-line bg-panel px-1.5 pt-1 pb-[max(6px,env(safe-area-inset-bottom))]"
      aria-label="Barre d’outils"
    >
      {item('pages', 'Pages', <FileStack className="size-5" />)}
      {item('tools', 'Outils', <ToolIcon className="size-5" />)}
      {item('ai', 'Claude', <Sparkles className={cn('size-5', reviewing && 'animate-pulse text-violet')} />, dot(pending))}
      {item('inspect', 'Propriétés', <SlidersHorizontal className="size-5" />, dot(selected, 'bg-accent'))}
      {item('diff', 'Comparer', <GitCompareArrows className="size-5" />)}
    </nav>
  );
}

function PagesSheet({ close }: { close: () => void }) {
  const doc = useDoc();
  const activeId = useUiStore((s) => s.activePageId);
  if (!doc) return null;
  const fileName = getPrimarySource()?.name ?? '';
  const width = Math.floor((Math.min(window.innerWidth, 560) - 32 - 16) / 3);
  const active = activeId ?? doc.pages[0]?.id;
  const act = (label: string, icon: ReactNode, run: () => void, danger?: boolean) => (
    <button
      type="button"
      onClick={run}
      className={cn('flex flex-col items-center gap-1 rounded-xl px-2 py-2 text-[10.5px] font-medium active:bg-hover', danger ? 'text-danger' : 'text-fg-muted')}
    >
      {icon}
      {label}
    </button>
  );
  return (
    <div className="space-y-3 px-4">
      <div className="grid grid-cols-5 gap-1 rounded-xl border border-line bg-subtle p-1">
        {act('Pivoter', <RotateCw className="size-5" />, () => active && rotatePages([active], 90))}
        {act('Dupliquer', <Copy className="size-5" />, () => active && duplicatePagesWithFeedback([active]))}
        {act('Vierge', <FilePlus2 className="size-5" />, () => insertBlankAfterActive())}
        {act('Insérer PDF', <FileInput className="size-5" />, () => {
          close();
          void insertPdfAfterActive();
        })}
        {act('Supprimer', <Trash2 className="size-5" />, () => active && deletePagesWithUndo([active]), true)}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {doc.pages.map((p, i) => (
          <button
            key={p.id}
            type="button"
            onClick={() => {
              useUiStore.getState().scrollToPage(p.id);
              close();
            }}
            className={cn('flex flex-col items-center gap-1 rounded-lg p-1', p.id === active && 'bg-accent-soft ring-1 ring-accent/40')}
          >
            <div className="overflow-hidden rounded-[3px] shadow-sm ring-1 ring-black/10">
              <PageThumb page={p} width={width - 8} pageIndex={i} total={doc.pages.length} branding={doc.branding} docMeta={doc} fileName={fileName} />
            </div>
            <span className={cn('text-[11px] tabular-nums', p.id === active ? 'font-semibold text-accent-fg' : 'text-fg-muted')}>{i + 1}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function ToolsSheet({ close }: { close: () => void }) {
  const tool = useUiStore((s) => s.tool);
  return (
    <div className="px-4">
      <div className="grid grid-cols-4 gap-2">
        {TOOLS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => {
              activateTool(t.id);
              close();
            }}
            className={cn(
              'flex aspect-square flex-col items-center justify-center gap-1.5 rounded-2xl border text-[11.5px] font-medium transition-colors',
              tool === t.id ? 'border-accent/50 bg-accent-soft text-accent-fg' : 'border-line bg-subtle text-fg-muted active:bg-hover',
            )}
          >
            <t.icon className="size-6" />
            {t.label}
          </button>
        ))}
      </div>
      <p className="mt-3 text-center text-[11.5px] leading-snug text-fg-subtle">
        Touchez deux fois un texte du PDF pour le modifier. Pincez pour zoomer.
        <br />
        Stylet (S-Pen) : la pression module l’épaisseur du trait, le bouton latéral efface ; le doigt fait alors défiler la page.
      </p>
    </div>
  );
}

function AiSheet({ close }: { close: () => void }) {
  const doc = useDoc();
  const activeId = useUiStore((s) => s.activePageId);
  const proposals = useAiStore((s) => s.proposals);
  const page = doc?.pages.find((p) => p.id === activeId) ?? doc?.pages[0];
  const ordered = useMemo(() => {
    const order = new Map((doc?.pages ?? []).map((p, i) => [p.id, i]));
    return [...proposals].sort((a, b) => (order.get(a.pageId) ?? 0) - (order.get(b.pageId) ?? 0) || a.createdAt - b.createdAt);
  }, [proposals, doc]);
  if (!doc || !page) return null;
  return (
    <div>
      <PageAiSection page={page} />
      {ordered.length > 0 && (
        <div className="space-y-3 px-4 pt-3">
          {ordered.map((p) => (
            <div key={p.id}>
              <button
                type="button"
                onClick={() => {
                  useAiStore.getState().setActive(p.id);
                  useUiStore.getState().scrollToPage(p.pageId, p.target.kind === 'element' ? p.target.elementId : undefined);
                  close();
                }}
                className="mb-1 text-[11px] font-medium text-accent-fg"
              >
                Page {doc.pages.findIndex((pg) => pg.id === p.pageId) + 1} · voir sur la page
              </button>
              <ProposalCard proposal={p} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function MenuSheet({ close }: { close: () => void }) {
  const doc = useDoc();
  const theme = useSettings((s) => s.theme);
  const setTheme = useSettings((s) => s.setTheme);
  const openDialog = useUiStore((s) => s.openDialog);
  const viewMode = useUiStore((s) => s.viewMode);
  const canInstall = useInstall((s) => !!s.prompt);
  const row = (label: string, icon: ReactNode, run: () => void, opts: { danger?: boolean; hint?: string } = {}) => (
    <button
      key={label}
      type="button"
      onClick={() => {
        close();
        run();
      }}
      className={cn('flex h-12 w-full items-center gap-3 rounded-xl px-3 text-left text-[14px] active:bg-hover', opts.danger ? 'text-danger' : 'text-fg')}
    >
      <span className={opts.danger ? 'text-danger' : 'text-fg-muted'}>{icon}</span>
      <span className="flex-1">{label}</span>
      {opts.hint && <span className="text-[11.5px] text-fg-subtle">{opts.hint}</span>}
    </button>
  );
  return (
    <div className="px-2">
      {row('Ouvrir un PDF ou un projet', <FolderOpen className="size-5" />, () => void openFromPicker(), { hint: 'Fichiers, Drive…' })}
      {!doc && row('Document d’exemple', <FileStack className="size-5" />, () => void openSample())}
      {doc && (
        <>
          {row('Exporter / partager', <Download className="size-5" />, () => openDialog('export'))}
          {row('Enregistrer le projet', <Save className="size-5" />, saveProjectFile, { hint: '.milooze.json' })}
          {row('Comparer avec une autre révision', <GitCompareArrows className="size-5" />, () => void compareWithRevision(), { hint: 'plans' })}
          {row('Rapport de relecture', <ClipboardList className="size-5" />, () => openDialog('report'), { hint: 'PDF, Excel' })}
          {row(viewMode === 'grid' ? 'Vue page' : 'Vue grille', viewMode === 'grid' ? <Columns2 className="size-5" /> : <LayoutGrid className="size-5" />, () =>
            useUiStore.getState().setViewMode(viewMode === 'grid' ? 'page' : 'grid'),
          )}
        </>
      )}
      <div className="my-1 h-px bg-line" />
      {row(
        theme === 'light' ? 'Thème noir OLED' : theme === 'oled' ? 'Thème sombre' : 'Thème clair',
        theme === 'dark' ? <Sun className="size-5" /> : <Moon className="size-5" />,
        // Téléphone : clair → noir OLED (écran AMOLED) → sombre → clair.
        () => setTheme(theme === 'light' ? 'oled' : theme === 'oled' ? 'dark' : 'light'),
        { hint: theme === 'oled' ? 'noir OLED' : theme === 'dark' ? 'sombre' : 'clair' },
      )}
      {row('Paramètres (clé API, modèle)', <Settings2 className="size-5" />, () => openDialog('settings'))}
      {canInstall && row('Installer l’application', <MonitorDown className="size-5" />, () => void installApp(), { hint: 'hors ligne' })}
      {doc && (
        <>
          <div className="my-1 h-px bg-line" />
          {row('Fermer le document', <X className="size-5" />, () => void closeDocument(), { danger: true })}
        </>
      )}
    </div>
  );
}

const TITLES: Record<Exclude<Sheet, null>, string> = {
  menu: 'Milooze PDF',
  pages: 'Pages',
  tools: 'Outils',
  ai: 'Révision par Claude',
  inspect: 'Propriétés',
};

/**
 * Interface mobile : barre supérieure compacte, page au centre (défilement au
 * doigt, pincement, double-tap pour éditer), barre d'outils au pouce et
 * tiroirs coulissants pour les pages, les outils, Claude et l'inspecteur.
 */
export function MobileShell({ center }: { center: ReactNode }) {
  const doc = useDoc();
  const [sheet, setSheet] = useState<Sheet>(null);
  const close = () => setSheet(null);
  return (
    <div className="flex h-full flex-col bg-bg text-fg">
      <MobileTopBar onMenu={() => setSheet('menu')} />
      <main className="relative min-h-0 flex-1">
        {center}
        {doc && <UndoPill />}
      </main>
      {doc && <ThumbBar sheet={sheet} setSheet={setSheet} />}
      <BottomSheet
        open={sheet !== null}
        onOpenChange={(o) => !o && close()}
        title={sheet ? TITLES[sheet] : ''}
        height={sheet === 'inspect' || sheet === 'pages' || sheet === 'ai' ? 'tall' : 'auto'}
        actions={
          <button type="button" aria-label="Fermer" onClick={close} className="flex size-9 items-center justify-center rounded-full text-fg-muted active:bg-hover">
            <X className="size-5" />
          </button>
        }
      >
        {sheet === 'menu' && <MenuSheet close={close} />}
        {sheet === 'pages' && <PagesSheet close={close} />}
        {sheet === 'tools' && <ToolsSheet close={close} />}
        {sheet === 'ai' && <AiSheet close={close} />}
        {sheet === 'inspect' && (
          <div className="h-full">
            <RightSidebar embedded />
          </div>
        )}
      </BottomSheet>
    </div>
  );
}
