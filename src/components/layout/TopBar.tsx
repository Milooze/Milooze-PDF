import {
  ChevronDown,
  Columns2,
  Command,
  FileDown,
  FileInput,
  FileOutput,
  FileSpreadsheet,
  FolderOpen,
  GitCompareArrows,
  History,
  LayoutGrid,
  Maximize,
  Minus,
  Moon,
  MoveHorizontal,
  PanelLeft,
  PanelRight,
  Plus,
  Redo2,
  Save,
  Search,
  Settings2,
  Sun,
  Undo2,
  X,
  ClipboardList,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, IconButton } from '@/components/ui/Button';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '@/components/ui/Menu';
import { Segmented } from '@/components/ui/Field';
import { Tooltip } from '@/components/ui/Tooltip';
import { cn } from '@/lib/cn';
import { relativeTime } from '@/lib/format';
import { setTitle } from '@/state/commands';
import { useDoc, useDocStore } from '@/state/documentStore';
import { insertPdfAfterActive } from '@/state/pageActions';
import { closeDocument, saveProjectFile } from '@/state/session';
import { useSettings } from '@/state/settingsStore';
import { nextZoomStep, useUiStore, ZOOM_STEPS } from '@/state/uiStore';
import { openFromPicker } from '@/state/fileActions';
import { openSearch, useSearch } from '@/state/searchStore';
import { compareWithRevision } from '@/state/revisionStore';

function Logo() {
  return (
    <div className="flex items-center gap-2 pr-1 select-none">
      <div className="relative flex size-7 items-center justify-center rounded-lg bg-gradient-to-br from-[#818CF8] to-[#6366F1] shadow-[0_2px_10px_rgb(99_102_241/0.45),inset_0_1px_0_rgb(255_255_255/0.25)]">
        <svg viewBox="0 0 16 16" className="size-4 text-white" fill="none">
          <path d="M4 2.5h5L12 5.5v8H4z" fill="currentColor" fillOpacity="0.95" />
          <path d="M9 2.5v3h3" fill="#C7D2FE" />
          <path d="M6 9h4M6 11h2.5" stroke="#4F46E5" strokeWidth="1.2" strokeLinecap="round" />
        </svg>
      </div>
      <div className="hidden leading-none whitespace-nowrap xl:block">
        <p className="text-[13px] font-semibold tracking-tight text-fg">Milooze PDF</p>
        <p className="mt-0.5 text-[10.5px] text-fg-subtle">Relecture &amp; raffinage</p>
      </div>
    </div>
  );
}

function TitleField() {
  const doc = useDoc();
  const dirty = useDocStore((s) => s.revision !== s.exportedRevision);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) ref.current?.select();
  }, [editing]);
  if (!doc) return null;
  const commit = () => {
    setEditing(false);
    if (draft.trim() && draft.trim() !== doc.title) setTitle(draft);
  };
  return (
    <div className="flex min-w-0 items-center gap-2">
      {editing ? (
        <input
          ref={ref}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') setEditing(false);
          }}
          className="h-7 w-[260px] rounded-md border border-accent/60 bg-subtle px-2 text-[13px] font-medium text-fg ring-2 ring-accent/20 outline-none"
          aria-label="Titre du projet"
        />
      ) : (
        <Tooltip content="Renommer le projet">
          <button
            type="button"
            onClick={() => {
              setDraft(doc.title);
              setEditing(true);
            }}
            className="h-7 max-w-[300px] min-w-0 truncate rounded-md px-2 text-[13px] font-medium text-fg hover:bg-hover"
          >
            {doc.title}
          </button>
        </Tooltip>
      )}
      {dirty && (
        <Tooltip content="Modifications non exportées (sauvegardées automatiquement dans le navigateur)">
          <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-warning/10 px-2 py-0.5 text-[11px] font-medium text-warning">
            <span className="size-1.5 animate-pulse-soft rounded-full bg-warning" />
            <span className="hidden xl:inline">Non exporté</span>
          </span>
        </Tooltip>
      )}
    </div>
  );
}

function HistoryControls() {
  const history = useDocStore((s) => s.history);
  const undo = useDocStore((s) => s.undo);
  const redo = useDocStore((s) => s.redo);
  const jump = useDocStore((s) => s.jumpTo);
  if (!history) return null;
  const canUndo = history.past.length > 0;
  const canRedo = history.future.length > 0;
  const entries = [
    ...history.past.map((e, i) => ({ label: e.label, at: e.at, index: i + 1, done: true })),
    ...history.future.map((e, i) => ({ label: e.label, at: e.at, index: history.past.length + i + 1, done: false })),
  ];
  return (
    <div className="flex items-center">
      <IconButton label={canUndo ? `Annuler « ${history.past[history.past.length - 1].label} »` : 'Annuler'} shortcut="Mod+Z" disabled={!canUndo} onClick={() => undo()}>
        <Undo2 className="size-4" />
      </IconButton>
      <IconButton label={canRedo ? `Rétablir « ${history.future[0].label} »` : 'Rétablir'} shortcut="Mod+Shift+Z" disabled={!canRedo} onClick={() => redo()}>
        <Redo2 className="size-4" />
      </IconButton>
      <Menu>
        <MenuTrigger asChild>
          <button
            type="button"
            aria-label="Historique des modifications"
            className="flex h-8 items-center gap-1 rounded-md px-1.5 text-fg-muted hover:bg-hover hover:text-fg"
          >
            <History className="size-4" />
            <span className="text-[11px] tabular-nums">{history.past.length}</span>
          </button>
        </MenuTrigger>
        <MenuContent className="max-h-[420px] w-[300px] overflow-y-auto">
          <MenuLabel>Historique ({entries.length})</MenuLabel>
          <MenuItem icon={<span className={cn('size-1.5 rounded-full', history.past.length === 0 ? 'bg-accent' : 'bg-fg-subtle')} />} onSelect={() => jump(0)}>
            <span className={cn(history.past.length === 0 && 'font-semibold')}>Document importé</span>
          </MenuItem>
          {entries.map((e) => (
            <MenuItem
              key={e.index}
              icon={<span className={cn('size-1.5 rounded-full', e.index === history.past.length ? 'bg-accent' : e.done ? 'bg-fg-subtle' : 'bg-line-strong')} />}
              onSelect={() => jump(e.index)}
              hint={relativeTime(e.at)}
            >
              <span className={cn(!e.done && 'text-fg-subtle line-through decoration-fg-subtle/40', e.index === history.past.length && 'font-semibold')}>{e.label}</span>
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
    </div>
  );
}

function ZoomControls() {
  const zoom = useUiStore((s) => s.zoom);
  const fitMode = useUiStore((s) => s.fitMode);
  const setZoom = useUiStore((s) => s.setZoom);
  const setFit = useUiStore((s) => s.setFitMode);
  const viewMode = useUiStore((s) => s.viewMode);
  const diffOpen = useUiStore((s) => s.diffOpen);
  const disabled = viewMode === 'grid' || diffOpen;
  return (
    <div className={cn('flex items-center rounded-md border border-line bg-subtle', disabled && 'pointer-events-none opacity-40')}>
      <IconButton label="Zoom arrière" shortcut="Mod+-" size="sm" onClick={() => setZoom(nextZoomStep(zoom, -1))}>
        <Minus className="size-3.5" />
      </IconButton>
      <Menu>
        <MenuTrigger asChild>
          <button type="button" className="flex h-7 min-w-[64px] items-center justify-center gap-1 px-1 text-[12px] font-medium text-fg tabular-nums hover:bg-hover">
            {Math.round(zoom * 100)} %
            <ChevronDown className="size-3 text-fg-subtle" />
          </button>
        </MenuTrigger>
        <MenuContent align="center" className="w-[220px]">
          <MenuItem icon={<MoveHorizontal className="size-3.5" />} shortcut="Shift+2" onSelect={() => setFit('width')} hint={fitMode === 'width' ? 'actif' : undefined}>
            Ajuster à la largeur
          </MenuItem>
          <MenuItem icon={<Maximize className="size-3.5" />} shortcut="Shift+1" onSelect={() => setFit('page')} hint={fitMode === 'page' ? 'actif' : undefined}>
            Ajuster à la page
          </MenuItem>
          <MenuSeparator />
          {ZOOM_STEPS.filter((z) => [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].includes(z)).map((z) => (
            <MenuItem key={z} onSelect={() => setZoom(z)} shortcut={z === 1 ? 'Mod+0' : undefined} hint={Math.abs(z - zoom) < 0.001 ? 'actif' : undefined}>
              {Math.round(z * 100)} %
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
      <IconButton label="Zoom avant" shortcut="Mod+=" size="sm" onClick={() => setZoom(nextZoomStep(zoom, 1))}>
        <Plus className="size-3.5" />
      </IconButton>
    </div>
  );
}

export function TopBar() {
  const doc = useDoc();
  const viewMode = useUiStore((s) => s.viewMode);
  const setViewMode = useUiStore((s) => s.setViewMode);
  const diffOpen = useUiStore((s) => s.diffOpen);
  const setDiffOpen = useUiStore((s) => s.setDiffOpen);
  const leftOpen = useUiStore((s) => s.leftOpen);
  const rightOpen = useUiStore((s) => s.rightOpen);
  const setLeftOpen = useUiStore((s) => s.setLeftOpen);
  const setRightOpen = useUiStore((s) => s.setRightOpen);
  const openDialog = useUiStore((s) => s.openDialog);
  const theme = useSettings((s) => s.theme);
  const toggleTheme = useSettings((s) => s.toggleTheme);
  const searchOpen = useSearch((s) => s.open);

  return (
    <header className="relative z-30 grid h-12 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 border-b border-line bg-panel px-2.5">
      <div className="flex min-w-0 items-center gap-2">
      <Logo />
      <div className="mx-1 h-5 w-px shrink-0 bg-line" />
      {doc ? (
        <>
          <Menu>
            <MenuTrigger asChild>
              <button type="button" className="flex h-7 items-center gap-1 rounded-md px-2 text-[12.5px] font-medium text-fg-muted hover:bg-hover hover:text-fg">
                Fichier
                <ChevronDown className="size-3 text-fg-subtle" />
              </button>
            </MenuTrigger>
            <MenuContent className="w-[260px]">
              <MenuItem icon={<FolderOpen className="size-3.5" />} shortcut="Mod+O" onSelect={() => void openFromPicker()}>
                Ouvrir un PDF ou un projet…
              </MenuItem>
              <MenuItem icon={<FileInput className="size-3.5" />} onSelect={() => void insertPdfAfterActive()}>
                Insérer les pages d’un PDF…
              </MenuItem>
              <MenuSeparator />
              <MenuItem icon={<Save className="size-3.5" />} shortcut="Mod+Shift+S" onSelect={saveProjectFile}>
                Enregistrer le projet
              </MenuItem>
              <MenuItem icon={<FileDown className="size-3.5" />} shortcut="Mod+S" onSelect={() => openDialog('export')}>
                Exporter…
              </MenuItem>
              <MenuItem
                icon={<FileOutput className="size-3.5" />}
                onSelect={() => {
                  const ui = useUiStore.getState();
                  const i = doc.pages.findIndex((p) => p.id === ui.activePageId);
                  ui.openExportFor([Math.max(0, i)]);
                }}
              >
                Extraire ou diviser des pages…
              </MenuItem>
              <MenuItem icon={<FileSpreadsheet className="size-3.5" />} onSelect={() => useUiStore.getState().setTablePick(true)}>
                Exporter un tableau vers Excel…
              </MenuItem>
              <MenuItem icon={<GitCompareArrows className="size-3.5" />} onSelect={() => void compareWithRevision()}>
                Comparer avec une autre révision…
              </MenuItem>
              <MenuItem icon={<ClipboardList className="size-3.5" />} onSelect={() => useUiStore.getState().openDialog('report')}>
                Rapport de relecture (PDF, Excel)…
              </MenuItem>
              <MenuSeparator />
              <MenuItem icon={<X className="size-3.5" />} onSelect={() => void closeDocument()}>
                Fermer le document
              </MenuItem>
            </MenuContent>
          </Menu>
          <TitleField />
        </>
      ) : (
        <span className="text-[12.5px] text-fg-muted">Aucun document</span>
      )}
      </div>

      {doc ? (
        <div className="hidden items-center gap-2 lg:flex">
          <HistoryControls />
          <div className="h-5 w-px bg-line" />
          <Segmented
            value={viewMode}
            onChange={(v) => setViewMode(v)}
            options={[
              { value: 'page', label: <Columns2 className="size-3.5" />, title: 'Vue page (zoom)' },
              { value: 'grid', label: <LayoutGrid className="size-3.5" />, title: 'Vue grille (Maj+G)' },
            ]}
            className="w-[76px]"
          />
          <ZoomControls />
        </div>
      ) : (
        <div />
      )}

      <div className="flex min-w-0 items-center justify-end gap-1">
        {doc && (
          <>
            <IconButton label="Rechercher et remplacer" shortcut="Mod+F" active={searchOpen} onClick={() => openSearch()}>
              <Search className="size-4" />
            </IconButton>
            <Tooltip content="Comparer l’original IA et la version raffinée" shortcut="Shift+C">
              <button
                type="button"
                onClick={() => setDiffOpen(!diffOpen)}
                aria-pressed={diffOpen}
                className={cn(
                  'flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] font-medium transition-colors',
                  diffOpen ? 'bg-accent-soft text-accent-fg' : 'text-fg-muted hover:bg-hover hover:text-fg',
                )}
              >
                <GitCompareArrows className="size-4" />
                <span className="hidden 2xl:inline">Diff</span>
              </button>
            </Tooltip>
            <IconButton label={leftOpen ? 'Masquer les pages' : 'Afficher les pages'} shortcut="[" active={leftOpen} onClick={() => setLeftOpen(!leftOpen)}>
              <PanelLeft className="size-4" />
            </IconButton>
            <IconButton label={rightOpen ? 'Masquer l’inspecteur' : 'Afficher l’inspecteur'} shortcut="]" active={rightOpen} onClick={() => setRightOpen(!rightOpen)}>
              <PanelRight className="size-4" />
            </IconButton>
          </>
        )}
        <IconButton label="Palette de commandes" shortcut="Mod+K" onClick={() => openDialog('palette')}>
          <Command className="size-4" />
        </IconButton>
        <IconButton label={theme === 'light' ? 'Mode sombre' : 'Mode clair'} onClick={toggleTheme}>
          {theme === 'light' ? <Moon className="size-4" /> : <Sun className="size-4" />}
        </IconButton>
        <IconButton label="Paramètres" onClick={() => openDialog('settings')}>
          <Settings2 className="size-4" />
        </IconButton>
        {doc && (
          <Button variant="primary" size="md" className="ml-1" icon={<FileDown className="size-4" />} onClick={() => openDialog('export')}>
            <span className="hidden sm:inline">Exporter le PDF</span>
          </Button>
        )}
      </div>
    </header>
  );
}
