import { AlertTriangle, AlignCenter, AlignLeft, AlignRight, ArrowDownToLine, ArrowUpToLine, Bold, Copy, Eye, EyeOff, History, Italic, Lock, Maximize2, PenLine, RotateCcw, ShieldCheck, Sparkles, Trash2, Unlock, WandSparkles, ExternalLink } from 'lucide-react';
import type { Draft } from 'immer';
import type { ReactNode } from 'react';
import { InlineDiff } from '@/components/diff/InlineDiff';
import { Button, IconButton } from '@/components/ui/Button';
import { ColorPicker } from '@/components/ui/ColorPicker';
import { Label, NumberField, Segmented, Select, Slider, Switch, TextArea, TextInput } from '@/components/ui/Field';
import { Row, Section } from '@/components/ui/Section';
import { useEraseStatus } from '@/engine/erasedPreview';
import { FONT_FAMILIES, getFamily, hasItalic, isPdfFamily, nearestWeight, weightsFor } from '@/engine/fonts';
import { cn } from '@/lib/cn';
import { formatDateTime } from '@/lib/format';
import { deleteElements, duplicateElements, elementName, reorderElement, setElementsLocked, updateElement } from '@/state/commands';
import { useDocStore } from '@/state/documentStore';
import { STAMP_PRESETS } from '@/state/factories';
import { noteRevision } from '@/state/revisions';
import { authorName, useSettings } from '@/state/settingsStore';
import { modelInfo } from '@/ai/models';
import { pushFollowingText } from '@/state/flowActions';
import { autoHeight, fitLetterSpacing, fitSizeForOverflow, setElementText, textOverflow } from '@/state/textOps';
import { clearRunAttr, cloneRuns } from '@/engine/richText';
import type {
  FontFamilyId,
  FontWeight,
  ImageElement,
  InkElement,
  MarkupElement,
  NoteElement,
  PageElement,
  PageModel,
  ShapeElement,
  StampElement,
  StampPreset,
  TextElement,
  TextStyle,
  LinkElement,
} from '@/state/types';
import { useUiStore } from '@/state/uiStore';
import { useFontVersion } from '@/hooks/useFontVersion';
import { AiRevisionBox } from './AiRevisionBox';
import { MeasureInspector } from './MeasureInspector';

const WEIGHT_LABEL: Record<number, string> = { 400: 'Normal', 500: 'Medium', 600: 'Semi-gras', 700: 'Gras' };

function upd<T extends PageElement>(el: T, label: string, recipe: (d: Draft<T>) => void, coalesce = true) {
  updateElement<T>(el.id, recipe, label, coalesce ? `${label}:${el.id}` : undefined);
}

/* ------------------------------------------------------------------ */
/* Géométrie et actions communes                                       */
/* ------------------------------------------------------------------ */

function GeometrySection({ el, page }: { el: PageElement; page: PageModel }) {
  const set = (k: 'x' | 'y' | 'w' | 'h', v: number) =>
    upd(el, 'Géométrie', (d) => {
      d.rect[k] = v;
      if (d.type === 'text' && k === 'w') d.rect.h = autoHeight(d.text, d.style, v, d.runs);
    });
  return (
    <Section title="Géométrie">
      <Row>
        <NumberField label="X" value={el.rect.x} min={-el.rect.w} max={page.width} unit="pt" onChange={(v) => set('x', v)} />
        <NumberField label="Y" value={el.rect.y} min={-el.rect.h} max={page.height} unit="pt" onChange={(v) => set('y', v)} />
        <NumberField label="L" value={el.rect.w} min={4} max={page.width * 2} unit="pt" onChange={(v) => set('w', v)} />
        <NumberField label="H" value={el.rect.h} min={4} max={page.height * 2} unit="pt" disabled={el.type === 'text'} onChange={(v) => set('h', v)} />
      </Row>
      <div className="flex items-center gap-1">
        <IconButton size="sm" label="Premier plan" onClick={() => reorderElement(el.id, 'front')}>
          <ArrowUpToLine className="size-3.5" />
        </IconButton>
        <IconButton size="sm" label="Arrière-plan" onClick={() => reorderElement(el.id, 'back')}>
          <ArrowDownToLine className="size-3.5" />
        </IconButton>
        <IconButton size="sm" label={el.locked ? 'Déverrouiller' : 'Verrouiller la position'} active={el.locked} onClick={() => setElementsLocked([el.id], !el.locked)}>
          {el.locked ? <Lock className="size-3.5" /> : <Unlock className="size-3.5" />}
        </IconButton>
        <IconButton size="sm" label="Dupliquer" shortcut="Mod+D" onClick={() => duplicateElements([el.id])}>
          <Copy className="size-3.5" />
        </IconButton>
        <div className="flex-1" />
        <IconButton size="sm" label="Supprimer" shortcut="Del" className="hover:bg-danger/10 hover:text-danger" onClick={() => deleteElements([el.id])}>
          <Trash2 className="size-3.5" />
        </IconButton>
      </div>
      <p className="text-[11px] text-fg-subtle">
        {el.author} · {formatDateTime(el.createdAt)}
      </p>
    </Section>
  );
}

/* ------------------------------------------------------------------ */
/* Texte                                                               */
/* ------------------------------------------------------------------ */

function TypographySection({ el }: { el: TextElement }) {
  const s = el.style;
  const setStyle = (label: string, patch: Partial<TextStyle>) =>
    upd(el, label, (d) => {
      Object.assign(d.style, patch);
      // Couleur, graisse, italique ou police choisis ici valent pour tout le bloc ;
      // un changement de corps garde les écarts relatifs entre segments.
      let runs = d.runs ? cloneRuns(d.runs) : undefined;
      if (patch.color !== undefined) runs = clearRunAttr(runs, 'color');
      if (patch.fontWeight !== undefined) runs = clearRunAttr(runs, 'fontWeight');
      if (patch.italic !== undefined) runs = clearRunAttr(runs, 'italic');
      if (patch.fontFamily !== undefined) runs = clearRunAttr(runs, 'fontFamily');
      // Les approches d'origine sont propres à la police détectée.
      if (patch.fontFamily !== undefined || patch.letterSpacing !== undefined) runs = clearRunAttr(runs, 'letterSpacing');
      if (runs) d.runs = runs;
      else delete d.runs;
      d.rect.h = autoHeight(d.text, d.style, d.rect.w, d.runs);
    });
  const weights = weightsFor(s.fontFamily);
  return (
    <Section title="Typographie">
      <div>
        <Label hint={getFamily(s.fontFamily).hint}>Police</Label>
        <Select
          value={s.fontFamily}
          onChange={(e) => {
            const fam = e.target.value as FontFamilyId;
            setStyle('Police', { fontFamily: fam, fontWeight: nearestWeight(fam, s.fontWeight) });
          }}
        >
          {isPdfFamily(s.fontFamily) && <option value={s.fontFamily}>Police du PDF ({getFamily(s.fontFamily).label})</option>}
          {FONT_FAMILIES.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
        </Select>
      </div>
      <Row>
        <div>
          <Label>Graisse</Label>
          <Select value={s.fontWeight} onChange={(e) => setStyle('Graisse', { fontWeight: Number(e.target.value) as FontWeight })}>
            {weights.map((w) => (
              <option key={w} value={w}>
                {WEIGHT_LABEL[w]}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Corps</Label>
          <NumberField value={s.fontSize} min={4} max={160} step={0.5} unit="pt" onChange={(v) => setStyle('Corps', { fontSize: v })} />
        </div>
        <div>
          <Label>Interlignage</Label>
          <NumberField value={s.lineHeight} min={0.7} max={3} step={0.05} precision={2} unit="×" onChange={(v) => setStyle('Interlignage', { lineHeight: v })} />
        </div>
        <div>
          <Label>Approche</Label>
          <NumberField value={s.letterSpacing} min={-5} max={20} step={0.1} precision={2} unit="pt" onChange={(v) => setStyle('Approche', { letterSpacing: v })} />
        </div>
      </Row>
      <div className="flex items-center gap-2">
        <Segmented
          className="flex-1"
          value={s.align}
          onChange={(v) => setStyle('Alignement', { align: v })}
          options={[
            { value: 'left', label: <AlignLeft className="size-3.5" />, title: 'Aligner à gauche' },
            { value: 'center', label: <AlignCenter className="size-3.5" />, title: 'Centrer' },
            { value: 'right', label: <AlignRight className="size-3.5" />, title: 'Aligner à droite' },
          ]}
        />
        <IconButton size="sm" label="Gras" active={s.fontWeight >= 600} onClick={() => setStyle('Gras', { fontWeight: nearestWeight(s.fontFamily, s.fontWeight >= 600 ? 400 : 700) })}>
          <Bold className="size-3.5" />
        </IconButton>
        <IconButton size="sm" label="Italique" active={s.italic} disabled={!hasItalic(s.fontFamily, s.fontWeight) && !s.italic} onClick={() => setStyle('Italique', { italic: !s.italic })}>
          <Italic className="size-3.5" />
        </IconButton>
      </div>
      <div>
        <Label>Couleur</Label>
        <ColorPicker value={s.color} onChange={(c) => setStyle('Couleur du texte', { color: c })} />
      </div>
    </Section>
  );
}

function OverflowSection({ el }: { el: TextElement }) {
  useFontVersion();
  const o = textOverflow(el);
  if (!o.overflows) return null;
  return (
    <div className="mx-3 mt-3 rounded-lg border border-warning/30 bg-warning/10 p-3">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
        <div className="min-w-0">
          <p className="text-[12.5px] font-medium text-fg">Débordement de mise en page</p>
          <p className="mt-0.5 text-[11.5px] leading-snug text-fg-muted">
            Le texte dépasse la zone d’origine de {Math.round(o.excess)} pt ({o.lineCount} ligne{o.lineCount > 1 ? 's' : ''}). Il risque de chevaucher le contenu suivant.
          </p>
        </div>
      </div>
      <div className="mt-2.5 grid grid-cols-2 gap-1.5">
        {o.excess > 0.2 && (
          <Button className="col-span-2" size="xs" variant="primary" icon={<ArrowDownToLine className="size-3" />} onClick={() => void pushFollowingText(el.id)}>
            Décaler le texte suivant
          </Button>
        )}
        <Button
          size="xs"
          variant="subtle"
          icon={<WandSparkles className="size-3" />}
          onClick={() => {
            const size = fitSizeForOverflow(el);
            upd(el, 'Ajuster le corps', (d) => {
              d.style.fontSize = size;
              d.rect.h = autoHeight(d.text, d.style, d.rect.w, d.runs);
            }, false);
          }}
        >
          Ajuster le corps
        </Button>
        <Button
          size="xs"
          variant="subtle"
          onClick={() =>
            upd(el, 'Resserrer l’interlignage', (d) => {
              const target = Math.max(0.9, d.style.lineHeight - 0.1);
              d.style.lineHeight = Math.round(target * 100) / 100;
              d.rect.h = autoHeight(d.text, d.style, d.rect.w, d.runs);
            }, false)
          }
        >
          Resserrer l’interlignage
        </Button>
        <Button
          size="xs"
          variant="subtle"
          onClick={() => {
            const ls = fitLetterSpacing(el);
            upd(el, 'Resserrer l’approche', (d) => {
              // Les approches propres aux segments suivent le même resserrement.
              const next = Math.round(ls * 100) / 100;
              const delta = next - d.style.letterSpacing;
              if (d.runs) for (const r of d.runs) if (r.letterSpacing !== undefined) r.letterSpacing = Math.round((r.letterSpacing + delta) * 1000) / 1000;
              d.style.letterSpacing = next;
              d.rect.h = autoHeight(d.text, d.style, d.rect.w, d.runs);
            }, false);
          }}
        >
          Resserrer l’approche
        </Button>
        <Button
          size="xs"
          variant="subtle"
          icon={<Maximize2 className="size-3" />}
          onClick={() =>
            upd(el, 'Étendre le masque', (d) => {
              if (!d.mask) return;
              const bottom = d.rect.y + d.rect.h;
              d.mask.rect.h = Math.max(d.mask.rect.h, bottom - d.mask.rect.y + 1);
              d.mask.rect.w = Math.max(d.mask.rect.w, d.rect.x + d.rect.w - d.mask.rect.x);
            }, false)
          }
        >
          Étendre le masque
        </Button>
      </div>
    </div>
  );
}

const SOURCE_LABEL = { original: 'Original', human: 'Humain', ai: 'Claude' } as const;

/** Historique des versions du bloc (couche delta) avec retour à une version. */
function RevisionsSection({ el }: { el: TextElement }) {
  const catalog = useSettings((s) => s.aiModels);
  const list = el.revisions ?? [];
  if (list.length < 2) return null;
  const restore = (i: number) => {
    const r = list[i];
    upd(
      el,
      'Rétablir une version',
      (d) => {
        // Version rétablie à l'identique : texte et segments de style.
        d.text = r.text;
        const runs = cloneRuns(r.runs);
        if (runs) d.runs = runs;
        else delete d.runs;
        d.rect.h = autoHeight(r.text, d.style, d.rect.w, d.runs);
        noteRevision(d, 'human', { author: authorName(), instruction: `Version du ${formatDateTime(r.at)} rétablie` });
      },
      false,
    );
  };
  return (
    <Section title={`Versions (${list.length})`} icon={<History className="size-3.5" />} defaultOpen={false}>
      <ol className="space-y-1.5">
        {[...list].reverse().map((r, k) => {
          const i = list.length - 1 - k;
          const prev = list[i - 1];
          const current = i === list.length - 1;
          return (
            <li key={`${r.at}-${i}`} className={cn('rounded-md border px-2 py-1.5', current ? 'border-accent/30 bg-accent-soft/40' : 'border-line bg-subtle')}>
              <div className="flex items-center gap-1.5">
                <span
                  className={cn(
                    'rounded px-1 text-[10px] font-semibold uppercase',
                    r.source === 'ai' ? 'bg-violet/15 text-violet' : r.source === 'human' ? 'bg-accent/15 text-accent-fg' : 'bg-hover text-fg-muted',
                  )}
                >
                  {SOURCE_LABEL[r.source]}
                </span>
                <span className="min-w-0 flex-1 truncate text-[11px] text-fg-subtle">
                  {r.source === 'ai' && r.model ? modelInfo(r.model, catalog).label : r.author} · {formatDateTime(r.at)}
                </span>
                {current ? (
                  <span className="text-[10.5px] text-accent-fg">actuelle</span>
                ) : (
                  <button type="button" onClick={() => restore(i)} className="flex items-center gap-1 text-[11px] text-fg-subtle hover:text-fg">
                    <RotateCcw className="size-3" /> Rétablir
                  </button>
                )}
              </div>
              {r.instruction && <p className="mt-0.5 truncate text-[10.5px] text-fg-subtle italic">{r.instruction}</p>}
              {prev ? (
                <InlineDiff before={prev.text} after={r.text} className="mt-1 line-clamp-4 text-[11.5px] leading-snug whitespace-pre-wrap text-fg-muted" />
              ) : (
                <p className="mt-1 line-clamp-3 text-[11.5px] leading-snug whitespace-pre-wrap text-fg-muted">{r.text}</p>
              )}
            </li>
          );
        })}
      </ol>
    </Section>
  );
}

function OriginalTextSection({ el }: { el: TextElement }) {
  const status = useEraseStatus((s) => s.status[el.id]);
  const mask = el.mask!;
  const method = el.erase ?? 'native';
  const native = !!el.origin && method === 'native';
  return (
    <Section title="Texte d’origine" defaultOpen={false}>
      <Switch
        checked={mask.enabled}
        onCheckedChange={(v) => upd(el, v ? 'Remplacer le texte d’origine' : 'Afficher le texte d’origine', (d) => void (d.mask!.enabled = v), false)}
        label="Remplacer le texte d’origine"
        description="Désactivé, l’ancien texte reste visible sous la correction."
      />
      {el.origin && mask.enabled && (
        <>
          <div>
            <Label hint="native : glyphes retirés du PDF">Méthode d’effacement</Label>
            <Segmented
              value={method}
              onChange={(v) => upd(el, v === 'native' ? 'Effacement natif' : 'Effacement par masque', (d) => void (d.erase = v), false)}
              options={[
                { value: 'native' as const, label: 'Native', title: 'Les glyphes d’origine sont retirés du flux de contenu' },
                { value: 'cover' as const, label: 'Masque', title: 'Un aplat de couleur recouvre le texte d’origine' },
              ]}
            />
          </div>
          {native && (
            <p
              className={cn(
                'flex items-start gap-1.5 rounded-md border px-2.5 py-2 text-[11.5px] leading-snug',
                status === 'cover' ? 'border-amber/30 bg-amber/10 text-amber' : 'border-emerald/25 bg-emerald/10 text-emerald',
              )}
            >
              {status === 'cover' ? <AlertTriangle className="mt-px size-3.5 shrink-0" /> : <ShieldCheck className="mt-px size-3.5 shrink-0" />}
              {status === 'cover'
                ? 'Les glyphes de ce bloc n’ont pas pu être isolés (police non analysable) : un masque de couleur les recouvre.'
                : status === 'native'
                  ? 'Glyphes d’origine retirés du flux de contenu : rien ne subsiste sous la correction, le texte voisin est intact.'
                  : 'Analyse du flux de contenu…'}
            </p>
          )}
        </>
      )}
      {mask.enabled && (!native || status === 'cover') && (
        <div>
          <Label hint="échantillonnée sur la page">Couleur du masque</Label>
          <ColorPicker value={mask.color} onChange={(c) => upd(el, 'Couleur du masque', (d) => void (d.mask!.color = c))} />
        </div>
      )}
    </Section>
  );
}

function TextInspector({ el, page }: { el: TextElement; page: PageModel }) {
  return (
    <>
      <OverflowSection el={el} />
      <Section title="Contenu">
        <TextArea
          value={el.text}
          rows={5}
          onChange={(e) => {
            const text = e.target.value;
            upd(el, 'Saisie de texte', (d) => {
              setElementText(d, text);
              noteRevision(d, 'human', { author: authorName() });
            });
          }}
          onKeyDown={(e) => e.stopPropagation()}
        />
        <Button size="xs" variant="ghost" icon={<PenLine className="size-3" />} onClick={() => useUiStore.getState().setEditingText(el.id)}>
          Modifier sur la page
        </Button>
        {el.runs && el.runs.length > 1 && (
          <p className="text-[11.5px] leading-snug text-fg-subtle">
            Styles d’origine conservés ({el.runs.length} segments : couleurs, graisses, tailles). Un réglage de typographie ci-dessous s’applique à tout le bloc.
          </p>
        )}
        {el.text.includes('\n') && (
          <Button
            size="xs"
            variant="ghost"
            title="Remplace les retours à la ligne du PDF par des espaces : le texte se recompose à la largeur du bloc"
            onClick={() => upd(el, 'Réunir les lignes', (d) => setElementText(d, d.text.replace(/\n+/g, ' ')), false)}
          >
            Réunir les lignes en paragraphe
          </Button>
        )}
        {el.origin && el.origin.originalText !== el.text && (
          <div className="rounded-md border border-line bg-subtle">
            <div className="flex items-center justify-between border-b border-line px-2.5 py-1.5">
              <span className="text-[11px] font-medium text-fg-muted">Modifications par rapport à l’original</span>
              <button
                type="button"
                onClick={() =>
                  upd(el, 'Restaurer le texte d’origine', (d) => {
                    d.text = d.origin!.originalText;
                    const runs = cloneRuns(d.origin!.originalRuns);
                    if (runs) d.runs = runs;
                    else delete d.runs;
                    d.rect.h = autoHeight(d.text, d.style, d.rect.w, d.runs);
                    noteRevision(d, 'human', { author: authorName(), instruction: 'Texte d’origine rétabli' });
                  }, false)
                }
                className="flex items-center gap-1 text-[11px] text-fg-subtle hover:text-fg"
              >
                <RotateCcw className="size-3" /> Restaurer
              </button>
            </div>
            <InlineDiff before={el.origin.originalText} after={el.text} className="mz-scroll max-h-[160px] overflow-y-auto px-2.5 py-2 text-[12px] leading-relaxed whitespace-pre-wrap text-fg-muted" />
          </div>
        )}
      </Section>
      <Section title="Révision IA" icon={<Sparkles className="size-3.5 text-violet" />}>
        <AiRevisionBox el={el} pageId={page.id} />
      </Section>
      <RevisionsSection el={el} />
      <TypographySection el={el} />
      {el.mask && <OriginalTextSection el={el} />}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Autres éléments                                                     */
/* ------------------------------------------------------------------ */

function MarkupInspector({ el }: { el: MarkupElement }) {
  return (
    <Section title="Annotation">
      <Segmented
        value={el.kind}
        onChange={(kind) => upd(el, 'Type d’annotation', (d) => void (d.kind = kind), false)}
        options={[
          { value: 'highlight', label: 'Surligner' },
          { value: 'underline', label: 'Souligner' },
          { value: 'strike', label: 'Barrer' },
        ]}
      />
      <div>
        <Label>Couleur</Label>
        <ColorPicker value={el.color} onChange={(c) => upd(el, 'Couleur', (d) => void (d.color = c))} />
      </div>
      <div>
        <Label hint={`${Math.round(el.opacity * 100)} %`}>Opacité</Label>
        <Slider value={el.opacity} min={0.1} max={1} step={0.05} onChange={(v) => upd(el, 'Opacité', (d) => void (d.opacity = v))} />
      </div>
    </Section>
  );
}

function NoteInspector({ el }: { el: NoteElement }) {
  return (
    <Section title="Note de révision">
      <TextArea
        value={el.text}
        rows={5}
        placeholder="Commentaire…"
        onChange={(e) => {
          const text = e.target.value;
          upd(el, 'Modifier la note', (d) => void (d.text = text));
        }}
        onKeyDown={(e) => e.stopPropagation()}
      />
      <Switch checked={el.resolved} onCheckedChange={(v) => upd(el, v ? 'Résoudre la note' : 'Rouvrir la note', (d) => void (d.resolved = v), false)} label="Résolue" />
      <div>
        <Label>Couleur</Label>
        <ColorPicker value={el.color} swatches={['#F59E0B', '#FDE047', '#10B981', '#0EA5E9', '#6366F1', '#8B5CF6', '#EC4899', '#F43F5E', '#64748B', '#111827']} onChange={(c) => upd(el, 'Couleur', (d) => void (d.color = c))} />
      </div>
    </Section>
  );
}

function StampInspector({ el }: { el: StampElement }) {
  return (
    <Section title="Tampon">
      <div>
        <Label>Modèle</Label>
        <Select
          value={el.preset}
          onChange={(e) => {
            const preset = e.target.value as StampPreset;
            upd(el, 'Modèle de tampon', (d) => {
              d.preset = preset;
              if (preset !== 'custom') {
                d.label = STAMP_PRESETS[preset].label;
                d.color = STAMP_PRESETS[preset].color;
              }
            }, false);
          }}
        >
          {(Object.keys(STAMP_PRESETS) as StampPreset[]).map((k) => (
            <option key={k} value={k}>
              {STAMP_PRESETS[k].name}
            </option>
          ))}
        </Select>
      </div>
      <div>
        <Label>Libellé</Label>
        <TextInput
          value={el.label}
          onChange={(e) => {
            const v = e.target.value.toUpperCase();
            upd(el, 'Libellé du tampon', (d) => {
              d.label = v;
              d.preset = 'custom';
            });
          }}
          onKeyDown={(e) => e.stopPropagation()}
        />
      </div>
      <div>
        <Label>Couleur</Label>
        <ColorPicker value={el.color} onChange={(c) => upd(el, 'Couleur', (d) => void (d.color = c))} />
      </div>
      <Switch checked={el.showMeta} onCheckedChange={(v) => upd(el, 'Mention auteur et date', (d) => void (d.showMeta = v), false)} label="Auteur et date" description={`${el.author} · ${formatDateTime(el.date)}`} />
    </Section>
  );
}

function InkInspector({ el }: { el: InkElement }) {
  return (
    <Section title={el.signature ? 'Signature' : 'Tracé'}>
      <div>
        <Label>Couleur</Label>
        <ColorPicker value={el.color} onChange={(c) => upd(el, 'Couleur', (d) => void (d.color = c))} />
      </div>
      <div>
        <Label hint={`${el.width.toFixed(1).replace('.', ',')} pt`}>Épaisseur</Label>
        <Slider value={el.width} min={0.4} max={8} step={0.1} onChange={(v) => upd(el, 'Épaisseur', (d) => void (d.width = v))} />
      </div>
      <div>
        <Label hint={`${Math.round(el.opacity * 100)} %`}>Opacité</Label>
        <Slider value={el.opacity} min={0.1} max={1} step={0.05} onChange={(v) => upd(el, 'Opacité', (d) => void (d.opacity = v))} />
      </div>
    </Section>
  );
}

function ImageInspector({ el }: { el: ImageElement }) {
  return (
    <Section title="Image">
      <p className="text-[11.5px] text-fg-muted">
        {el.naturalWidth} × {el.naturalHeight} px · {el.mime === 'image/png' ? 'PNG' : 'JPEG'} · {Math.round((el.naturalWidth / el.rect.w) * 72)} ppp
      </p>
      <div>
        <Label hint={`${Math.round(el.opacity * 100)} %`}>Opacité</Label>
        <Slider value={el.opacity} min={0.05} max={1} step={0.05} onChange={(v) => upd(el, 'Opacité', (d) => void (d.opacity = v))} />
      </div>
      <Button
        size="xs"
        variant="subtle"
        onClick={() =>
          upd(el, 'Proportions d’origine', (d) => {
            d.rect.h = (d.rect.w * d.naturalHeight) / d.naturalWidth;
          }, false)
        }
      >
        Rétablir les proportions
      </Button>
    </Section>
  );
}

function ShapeInspector({ el }: { el: ShapeElement }) {
  return (
    <Section title={el.cloud ? 'Nuage de révision' : 'Masque / forme'}>
      <div>
        <Label>Remplissage</Label>
        <ColorPicker value={el.fill} onChange={(c) => upd(el, 'Remplissage', (d) => void (d.fill = c))} />
      </div>
      <div>
        <Label hint={`${Math.round(el.fillOpacity * 100)} %`}>Opacité</Label>
        <Slider value={el.fillOpacity} min={0} max={1} step={0.05} onChange={(v) => upd(el, 'Opacité', (d) => void (d.fillOpacity = v))} />
      </div>
      <Switch
        checked={!!el.stroke}
        onCheckedChange={(v) => upd(el, 'Contour', (d) => void (d.stroke = v ? '#111827' : null), false)}
        label="Contour"
      />
      {el.stroke && (
        <Switch checked={!!el.cloud} onCheckedChange={(v) => upd(el, 'Nuage de révision', (d) => void (d.cloud = v || undefined), false)} label="Nuage de révision (plans)" />
      )}
      {el.stroke && (
        <Row>
          <ColorPicker value={el.stroke} onChange={(c) => upd(el, 'Couleur du contour', (d) => void (d.stroke = c))} />
          <NumberField value={el.strokeWidth} min={0.25} max={12} step={0.25} precision={2} unit="pt" onChange={(v) => upd(el, 'Épaisseur du contour', (d) => void (d.strokeWidth = v))} />
        </Row>
      )}
    </Section>
  );
}

/** Lien : adresse web (ou courriel) ou page du document ; invisible dans le PDF, cliquable. */
function LinkInspector({ el }: { el: LinkElement }) {
  const pages = useDocStore((s) => s.history?.present.pages ?? []);
  const target = el.target;
  const pageIndex = target.kind === 'page' ? pages.findIndex((p) => p.id === target.pageId) : -1;
  const open = () => {
    if (target.kind === 'url') {
      if (target.url) window.open(target.url, '_blank', 'noopener,noreferrer');
    } else if (pageIndex >= 0) useUiStore.getState().scrollToPage(target.pageId);
  };
  return (
    <Section title="Lien">
      <Segmented
        value={target.kind}
        onChange={(k) =>
          upd(el, 'Type de lien', (d) => void (d.target = k === 'url' ? { kind: 'url', url: '' } : { kind: 'page', pageId: pages[0]?.id ?? '' }), false)
        }
        options={[
          { value: 'url' as const, label: 'Adresse web' },
          { value: 'page' as const, label: 'Page du document' },
        ]}
      />
      {target.kind === 'url' ? (
        <div>
          <Label>Adresse</Label>
          <TextInput
            key={el.id}
            autoFocus={!target.url}
            defaultValue={target.url}
            placeholder="https://… ou nom@exemple.fr"
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
            onBlur={(e) => {
              const raw = e.target.value.trim();
              const url = !raw ? '' : /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(raw) ? `mailto:${raw}` : /^(https?:|mailto:|tel:)/i.test(raw) ? raw : `https://${raw}`;
              if (url !== target.url) upd(el, 'Adresse du lien', (d) => void (d.target = { kind: 'url', url }), false);
            }}
          />
        </div>
      ) : (
        <div>
          <Label hint={`sur ${pages.length}`}>Page</Label>
          <NumberField
            value={pageIndex + 1}
            min={1}
            max={pages.length}
            step={1}
            precision={0}
            onChange={(v) => {
              const p = pages[Math.round(v) - 1];
              if (p) upd(el, 'Page du lien', (d) => void (d.target = { kind: 'page', pageId: p.id }), false);
            }}
          />
        </div>
      )}
      <Button size="sm" variant="secondary" icon={<ExternalLink className="size-3.5" />} disabled={target.kind === 'url' ? !target.url : pageIndex < 0} onClick={open}>
        {target.kind === 'url' ? 'Ouvrir le lien' : 'Aller à la page'}
      </Button>
      <p className="text-[11px] leading-snug text-fg-subtle">Invisible dans le PDF exporté : un clic sur la zone ouvre la cible dans tout lecteur PDF.</p>
    </Section>
  );
}

const TITLES: Record<PageElement['type'], { title: string; icon: ReactNode }> = {
  text: { title: 'Bloc de texte', icon: null },
  markup: { title: 'Annotation', icon: null },
  note: { title: 'Note', icon: null },
  stamp: { title: 'Tampon', icon: null },
  ink: { title: 'Tracé', icon: null },
  image: { title: 'Image', icon: null },
  shape: { title: 'Masque', icon: null },
  measure: { title: 'Mesure', icon: null },
  link: { title: 'Lien', icon: null },
};

export function ElementInspector({ ids }: { ids: string[] }) {
  const doc = useDocStore((s) => s.history?.present);
  if (!doc) return null;
  const found = ids
    .map((id) => {
      for (const page of doc.pages) {
        const el = page.elements.find((e) => e.id === id);
        if (el) return { el, page };
      }
      return null;
    })
    .filter(Boolean) as { el: PageElement; page: PageModel }[];
  if (!found.length) return null;
  if (found.length > 1) {
    return (
      <Section title={`${found.length} éléments sélectionnés`}>
        <div className="grid grid-cols-2 gap-1.5">
          <Button size="sm" variant="subtle" icon={<Copy className="size-3.5" />} onClick={() => duplicateElements(ids)}>
            Dupliquer
          </Button>
          <Button size="sm" variant="danger" icon={<Trash2 className="size-3.5" />} onClick={() => deleteElements(ids)}>
            Supprimer
          </Button>
          <Button size="sm" variant="subtle" icon={<Lock className="size-3.5" />} onClick={() => setElementsLocked(ids, true)}>
            Verrouiller
          </Button>
          <Button size="sm" variant="subtle" icon={<Unlock className="size-3.5" />} onClick={() => setElementsLocked(ids, false)}>
            Déverrouiller
          </Button>
        </div>
      </Section>
    );
  }
  const { el, page } = found[0];
  return (
    <div>
      <div className="flex items-center gap-2 border-b border-line px-3 py-2.5">
        <span className="text-[13px] font-semibold text-fg">{el.type === 'text' && el.origin ? 'Texte corrigé' : TITLES[el.type].title}</span>
        <span className="min-w-0 truncate text-[11px] text-fg-subtle">· {elementName(el)}</span>
        {el.type === 'text' && el.provenance && (
          <span
            className={cn('shrink-0 rounded px-1 text-[10px] font-semibold', el.provenance.source === 'ai' ? 'bg-violet/15 text-violet' : 'bg-accent/15 text-accent-fg')}
            title={el.provenance.source === 'ai' ? 'Dernière modification proposée par Claude et acceptée' : 'Dernière modification manuelle'}
          >
            {el.provenance.source === 'ai' ? 'IA' : 'Manuel'}
          </span>
        )}
        {el.type === 'text' && el.mask && (
          <IconButton
            size="sm"
            className="ml-auto"
            label={el.mask.enabled ? 'Voir le texte d’origine' : 'Masquer le texte d’origine'}
            onClick={() => upd(el, el.mask!.enabled ? 'Afficher l’original' : 'Masquer l’original', (d) => void (d.mask!.enabled = !d.mask!.enabled), false)}
          >
            {el.mask.enabled ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
          </IconButton>
        )}
      </div>
      {el.type === 'text' && <TextInspector el={el} page={page} />}
      {el.type === 'markup' && <MarkupInspector el={el} />}
      {el.type === 'note' && <NoteInspector el={el} />}
      {el.type === 'stamp' && <StampInspector el={el} />}
      {el.type === 'ink' && <InkInspector el={el} />}
      {el.type === 'image' && <ImageInspector el={el} />}
      {el.type === 'shape' && <ShapeInspector el={el} />}
      {el.type === 'measure' && <MeasureInspector el={el} page={page} />}
      {el.type === 'link' && <LinkInspector el={el} />}
      <GeometrySection el={el} page={page} />
    </div>
  );
}
