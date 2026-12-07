import { motion } from 'framer-motion';
import { ChevronUp, Hand, Highlighter, ImagePlus, MessageSquarePlus, MousePointer2, PenLine, Ruler, Signature, Square, Stamp, Strikethrough, Type, Underline, Link2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { ColorDot } from '@/components/ui/ColorDot';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '@/components/ui/Menu';
import { Tooltip } from '@/components/ui/Tooltip';
import { cn } from '@/lib/cn';
import { STAMP_PRESETS } from '@/state/factories';
import { insertImageFromPicker } from '@/state/mediaActions';
import type { StampPreset } from '@/state/types';
import { useUiStore, type ToolId } from '@/state/uiStore';
import { useDocStore } from '@/state/documentStore';

interface ToolDef {
  id: ToolId;
  label: string;
  shortcut: string;
  icon: ReactNode;
}

const GROUPS: ToolDef[][] = [
  [
    { id: 'select', label: 'Sélection', shortcut: 'V', icon: <MousePointer2 className="size-4" /> },
    { id: 'hand', label: 'Main (ou maintenir Espace)', shortcut: 'H', icon: <Hand className="size-4" /> },
  ],
  [
    { id: 'text', label: 'Texte : modifier ou ajouter', shortcut: 'T', icon: <Type className="size-4" /> },
    { id: 'shape', label: 'Masque (cacher une zone)', shortcut: 'M', icon: <Square className="size-4" /> },
    { id: 'measure', label: 'Mesurer (distance, surface)', shortcut: 'K', icon: <Ruler className="size-4" /> },
    { id: 'link', label: 'Lien : encadrer un texte (adresse web, renvoi à une page)', shortcut: 'W', icon: <Link2 className="size-4" /> },
  ],
  [
    { id: 'highlight', label: 'Surligner', shortcut: 'L', icon: <Highlighter className="size-4" /> },
    { id: 'underline', label: 'Souligner', shortcut: 'U', icon: <Underline className="size-4" /> },
    { id: 'strike', label: 'Barrer', shortcut: 'X', icon: <Strikethrough className="size-4" /> },
    { id: 'note', label: 'Note adhésive', shortcut: 'N', icon: <MessageSquarePlus className="size-4" /> },
  ],
  [
    { id: 'stamp', label: 'Tampon', shortcut: 'S', icon: <Stamp className="size-4" /> },
    { id: 'draw', label: 'Dessin à main levée', shortcut: 'D', icon: <PenLine className="size-4" /> },
    { id: 'signature', label: 'Signature', shortcut: 'G', icon: <Signature className="size-4" /> },
    { id: 'image', label: 'Insérer une image', shortcut: 'I', icon: <ImagePlus className="size-4" /> },
  ],
];

export function activateTool(id: ToolId): void {
  const ui = useUiStore.getState();
  if (id === 'signature') {
    ui.openDialog('signature');
    return;
  }
  if (id === 'image') {
    void insertImageFromPicker();
    return;
  }
  ui.setTool(id);
}

function ToolButton({ def, active }: { def: ToolDef; active: boolean }) {
  return (
    <Tooltip content={def.label} shortcut={def.shortcut} side="top">
      <button
        type="button"
        aria-label={def.label}
        aria-pressed={active}
        onClick={() => activateTool(def.id)}
        className={cn(
          'relative flex size-9 items-center justify-center rounded-lg text-fg-muted transition-colors duration-150 hover:bg-hover hover:text-fg',
          active && 'text-white hover:bg-transparent hover:text-white',
        )}
      >
        {active && (
          <motion.span
            layoutId="tool-active"
            className="absolute inset-0 rounded-lg bg-accent shadow-[0_2px_8px_rgb(99_102_241/0.45)]"
            transition={{ type: 'spring', stiffness: 520, damping: 38 }}
          />
        )}
        <span className="relative">{def.icon}</span>
      </button>
    </Tooltip>
  );
}

/** Options de l'outil Mesure : distance ou surface, échelle de la page active. */
function MeasureOptions() {
  const kind = useUiStore((s) => s.toolOptions.measureKind);
  const setOpts = useUiStore((s) => s.setToolOptions);
  const activeId = useUiStore((s) => s.activePageId);
  const label = useDocStore((s) => s.history?.present.pages.find((p) => p.id === activeId)?.scale?.label ?? '1:1');
  return (
    <div className="flex items-center gap-1 px-1">
      {(['distance', 'area'] as const).map((k) => (
        <button
          key={k}
          type="button"
          onClick={() => setOpts({ measureKind: k })}
          className={cn('h-7 rounded-md px-2 text-[11.5px] font-medium', kind === k ? 'bg-accent-soft text-accent-fg' : 'text-fg-muted hover:bg-hover')}
        >
          {k === 'distance' ? 'Distance' : 'Surface'}
        </button>
      ))}
      <Tooltip content="Échelle du plan et étalonnage (inspecteur de page)" side="top">
        <button
          type="button"
          onClick={() => {
            const ui = useUiStore.getState();
            ui.setRightOpen(true);
            ui.setInspectorTab('page');
          }}
          className="h-7 rounded-md px-2 text-[11.5px] text-fg-muted tabular-nums hover:bg-hover"
        >
          Échelle {label}
        </button>
      </Tooltip>
    </div>
  );
}

export function ToolPalette() {
  const tool = useUiStore((s) => s.tool);
  const opts = useUiStore((s) => s.toolOptions);
  const setOpts = useUiStore((s) => s.setToolOptions);
  const isMarkup = tool === 'highlight' || tool === 'underline' || tool === 'strike';
  return (
    <motion.div
      initial={{ y: 24, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
      className="mz-glass mz-pop pointer-events-auto flex items-center gap-1 rounded-xl p-1"
      role="toolbar"
      aria-label="Outils"
    >
      {GROUPS.map((group, gi) => (
        <div key={gi} className="flex items-center gap-0.5">
          {gi > 0 && <div className="mx-1 h-5 w-px bg-line" />}
          {group.map((def) => (
            <ToolButton key={def.id} def={def} active={tool === def.id} />
          ))}
        </div>
      ))}
      {(tool === 'stamp' || isMarkup || tool === 'draw' || tool === 'measure') && <div className="mx-1 h-5 w-px bg-line" />}
      {tool === 'measure' && <MeasureOptions />}
      {tool === 'stamp' && (
        <Menu>
          <MenuTrigger asChild>
            <button type="button" className="flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium text-fg hover:bg-hover">
              <ColorDot color={STAMP_PRESETS[opts.stampPreset].color} />
              {opts.stampPreset === 'custom' ? opts.stampLabel : STAMP_PRESETS[opts.stampPreset].name}
              <ChevronUp className="size-3.5 text-fg-subtle" />
            </button>
          </MenuTrigger>
          <MenuContent side="top" align="end">
            <MenuLabel>Tampon à poser</MenuLabel>
            {(Object.keys(STAMP_PRESETS) as StampPreset[]).map((k) => (
              <MenuItem key={k} icon={<ColorDot color={STAMP_PRESETS[k].color} />} onSelect={() => setOpts({ stampPreset: k })} hint={k === opts.stampPreset ? 'actif' : undefined}>
                {STAMP_PRESETS[k].name}
              </MenuItem>
            ))}
            <MenuSeparator />
            <div className="px-2 py-1.5">
              <label className="mb-1 block text-[11px] text-fg-subtle">Libellé personnalisé</label>
              <input
                value={opts.stampLabel}
                onChange={(e) => setOpts({ stampLabel: e.target.value.toUpperCase(), stampPreset: 'custom' })}
                onKeyDown={(e) => e.stopPropagation()}
                className="h-7 w-full rounded-md border border-line bg-subtle px-2 text-[12px] text-fg uppercase outline-none focus:border-accent/60"
              />
            </div>
          </MenuContent>
        </Menu>
      )}
      {isMarkup && (
        <div className="flex items-center gap-1 px-1">
          {['#FDE047', '#86EFAC', '#93C5FD', '#F9A8D4', '#F43F5E', '#10B981'].map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`Couleur ${c}`}
              onClick={() => setOpts({ markupColors: { ...opts.markupColors, [tool]: c } })}
              className={cn(
                'size-5 rounded-full ring-1 ring-black/15 transition-transform ring-inset hover:scale-110',
                opts.markupColors[tool as 'highlight'] === c && 'outline-2 outline-offset-2 outline-accent',
              )}
              style={{ background: c }}
            />
          ))}
          <Tooltip content="Accrocher au texte : suit les lignes comme une sélection" side="top">
            <button
              type="button"
              onClick={() => setOpts({ snapToText: !opts.snapToText })}
              className={cn('ml-1 h-7 rounded-md px-2 text-[11.5px] font-medium', opts.snapToText ? 'bg-accent-soft text-accent-fg' : 'text-fg-muted hover:bg-hover')}
            >
              Accrocher
            </button>
          </Tooltip>
        </div>
      )}
      {tool === 'draw' && (
        <div className="flex items-center gap-1 px-1">
          {['#1E3A8A', '#111827', '#DC2626', '#059669', '#7C3AED'].map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`Couleur ${c}`}
              onClick={() => setOpts({ inkColor: c })}
              className={cn('size-5 rounded-full ring-1 ring-black/15 ring-inset hover:scale-110', opts.inkColor === c && 'outline-2 outline-offset-2 outline-accent')}
              style={{ background: c }}
            />
          ))}
          {[1, 1.6, 3].map((w) => (
            <button
              key={w}
              type="button"
              aria-label={`Épaisseur ${w} pt`}
              onClick={() => setOpts({ inkWidth: w })}
              className={cn('flex size-7 items-center justify-center rounded-md hover:bg-hover', opts.inkWidth === w && 'bg-accent-soft')}
            >
              <span className="rounded-full bg-fg" style={{ width: 4 + w * 2.4, height: 4 + w * 2.4 }} />
            </button>
          ))}
        </div>
      )}
    </motion.div>
  );
}
