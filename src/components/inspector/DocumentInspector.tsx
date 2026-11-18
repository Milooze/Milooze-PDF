import { AlertTriangle, Droplets, FileText, Hash, PanelBottom, PanelTop, Type, ClipboardList } from 'lucide-react';
import type { Draft } from 'immer';
import { ColorPicker } from '@/components/ui/ColorPicker';
import { Label, NumberField, Select, Slider, Switch, TextInput } from '@/components/ui/Field';
import { Row, Section } from '@/components/ui/Section';
import { TOKENS } from '@/engine/branding';
import { FONT_FAMILIES } from '@/engine/fonts';
import { formatBytes } from '@/lib/format';
import { setTitle, updateBranding, updateMetadata } from '@/state/commands';
import { useUiStore } from '@/state/uiStore';
import { Button } from '@/components/ui/Button';
import { useDoc, useDocStore } from '@/state/documentStore';
import type { BandContent, Branding, FontFamilyId, PageNumberPosition } from '@/state/types';
import { DocumentReviewSection } from '@/components/ai/DocumentReviewSection';

const stop = (e: React.KeyboardEvent) => e.stopPropagation();

function TokenHelp() {
  return (
    <div className="flex flex-wrap gap-1">
      {TOKENS.map((t) => (
        <span key={t.token} title={t.label} className="rounded bg-subtle px-1.5 py-0.5 font-mono text-[10.5px] text-fg-muted ring-1 ring-line">
          {t.token}
        </span>
      ))}
    </div>
  );
}

function BandEditor({ band, which }: { band: BandContent; which: 'header' | 'footer' }) {
  const label = which === 'header' ? 'En-tête' : 'Pied de page';
  const set = (recipe: (b: Draft<BandContent>) => void, l = label) => updateBranding((b) => recipe(b[which]), l);
  return (
    <Section
      title={label}
      icon={which === 'header' ? <PanelTop className="size-3.5" /> : <PanelBottom className="size-3.5" />}
      defaultOpen={band.enabled}
      actions={<Switch ariaLabel={`Afficher ${which === 'header' ? 'l’en-tête' : 'le pied de page'}`} checked={band.enabled} onCheckedChange={(v) => set((b) => void (b.enabled = v), v ? `Activer : ${label}` : `Désactiver : ${label}`)} />}
    >
      {(['left', 'center', 'right'] as const).map((pos) => (
        <div key={pos}>
          <Label>{pos === 'left' ? 'Gauche' : pos === 'center' ? 'Centre' : 'Droite'}</Label>
          <TextInput value={band[pos]} disabled={!band.enabled} onKeyDown={stop} onChange={(e) => set((b) => void (b[pos] = e.target.value))} />
        </div>
      ))}
    </Section>
  );
}

export function DocumentInspector() {
  const doc = useDoc();
  const sources = useDocStore((s) => s.sources);
  if (!doc) return null;
  const b = doc.branding;
  const setB = (recipe: (b: Draft<Branding>) => void, label?: string) => updateBranding(recipe, label);
  return (
    <div>
      <DocumentReviewSection />

      <div className="border-b border-line px-3 py-3">
        <Button className="w-full" size="sm" variant="subtle" icon={<ClipboardList className="size-3.5" />} onClick={() => useUiStore.getState().openDialog('report')}>
          Rapport de relecture (PDF, Excel)
        </Button>
      </div>

      <Section title="Document" icon={<FileText className="size-3.5" />}>
        <div>
          <Label>Titre</Label>
          <TextInput defaultValue={doc.title} key={doc.title} onKeyDown={(e) => { stop(e); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} onBlur={(e) => e.target.value.trim() !== doc.title && setTitle(e.target.value)} />
        </div>
        <div>
          <Label>Auteur</Label>
          <TextInput value={doc.metadata.author} onKeyDown={stop} onChange={(e) => updateMetadata({ author: e.target.value })} />
        </div>
        <div>
          <Label>Sujet</Label>
          <TextInput value={doc.metadata.subject} onKeyDown={stop} onChange={(e) => updateMetadata({ subject: e.target.value })} />
        </div>
        <div>
          <Label hint="séparés par des virgules">Mots-clés</Label>
          <TextInput value={doc.metadata.keywords} onKeyDown={stop} onChange={(e) => updateMetadata({ keywords: e.target.value })} />
        </div>
      </Section>

      <BandEditor band={b.header} which="header" />
      <BandEditor band={b.footer} which="footer" />

      <Section
        title="Numérotation"
        icon={<Hash className="size-3.5" />}
        defaultOpen={b.pageNumbers.enabled}
        actions={<Switch ariaLabel="Numéros de page dynamiques" checked={b.pageNumbers.enabled} onCheckedChange={(v) => setB((x) => void (x.pageNumbers.enabled = v), v ? 'Activer la numérotation' : 'Désactiver la numérotation')} />}
      >
        <div>
          <Label>Format</Label>
          <TextInput value={b.pageNumbers.format} disabled={!b.pageNumbers.enabled} onKeyDown={stop} onChange={(e) => setB((x) => void (x.pageNumbers.format = e.target.value))} />
        </div>
        <div>
          <Label>Position</Label>
          <Select value={b.pageNumbers.position} disabled={!b.pageNumbers.enabled} onChange={(e) => setB((x) => void (x.pageNumbers.position = e.target.value as PageNumberPosition))}>
            <option value="bottom-left">Bas, à gauche</option>
            <option value="bottom-center">Bas, au centre</option>
            <option value="bottom-right">Bas, à droite</option>
            <option value="top-right">Haut, à droite</option>
          </Select>
        </div>
        <TokenHelp />
      </Section>

      <Section
        title="Filigrane"
        icon={<Droplets className="size-3.5" />}
        defaultOpen={b.watermark.enabled}
        actions={<Switch ariaLabel="Filigrane de sécurité" checked={b.watermark.enabled} onCheckedChange={(v) => setB((x) => void (x.watermark.enabled = v), v ? 'Activer le filigrane' : 'Désactiver le filigrane')} />}
      >
        <div>
          <Label>Texte</Label>
          <TextInput value={b.watermark.text} disabled={!b.watermark.enabled} onKeyDown={stop} onChange={(e) => setB((x) => void (x.watermark.text = e.target.value))} />
        </div>
        <Row>
          <div>
            <Label>Couleur</Label>
            <ColorPicker value={b.watermark.color} onChange={(c) => setB((x) => void (x.watermark.color = c))} />
          </div>
          <div>
            <Label>Corps</Label>
            <NumberField value={b.watermark.fontSize} min={12} max={200} unit="pt" onChange={(v) => setB((x) => void (x.watermark.fontSize = v))} />
          </div>
        </Row>
        <div>
          <Label hint={`${Math.round(b.watermark.opacity * 100)} %`}>Opacité</Label>
          <Slider value={b.watermark.opacity} min={0.03} max={0.6} step={0.01} onChange={(v) => setB((x) => void (x.watermark.opacity = v))} />
        </div>
        <div>
          <Label hint={`${b.watermark.angle}°`}>Angle</Label>
          <Slider value={b.watermark.angle} min={-90} max={90} step={1} onChange={(v) => setB((x) => void (x.watermark.angle = v))} />
        </div>
        <Switch checked={b.watermark.tiled} onCheckedChange={(v) => setB((x) => void (x.watermark.tiled = v), 'Mosaïque du filigrane')} label="Répéter en mosaïque" description="Plus difficile à retirer par recadrage." />
      </Section>

      <Section title="Style des bandeaux" icon={<Type className="size-3.5" />} defaultOpen={false}>
        <div>
          <Label>Police</Label>
          <Select value={b.fontFamily} onChange={(e) => setB((x) => void (x.fontFamily = e.target.value as FontFamilyId), 'Police des bandeaux')}>
            {FONT_FAMILIES.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </Select>
        </div>
        <Row>
          <div>
            <Label>Corps</Label>
            <NumberField value={b.fontSize} min={5} max={20} step={0.5} unit="pt" onChange={(v) => setB((x) => void (x.fontSize = v))} />
          </div>
          <div>
            <Label>Marge</Label>
            <NumberField value={b.margin} min={8} max={96} unit="pt" onChange={(v) => setB((x) => void (x.margin = v))} />
          </div>
        </Row>
        <div>
          <Label>Couleur</Label>
          <ColorPicker value={b.color} onChange={(c) => setB((x) => void (x.color = c))} />
        </div>
        <Switch checked={b.dividers} onCheckedChange={(v) => setB((x) => void (x.dividers = v), 'Filets de séparation')} label="Filets de séparation" />
        <Switch checked={b.skipFirstPage} onCheckedChange={(v) => setB((x) => void (x.skipFirstPage = v), 'Ignorer la première page')} label="Ignorer la première page" description="Idéal avec une page de garde." />
      </Section>

      <Section title="Sources" defaultOpen={false}>
        {Object.values(sources).map((s) => (
          <div key={s.id} className="rounded-md border border-line bg-subtle p-2.5">
            <p className="truncate text-[12px] font-medium text-fg" title={s.name}>
              {s.name}
            </p>
            <p className="mt-0.5 text-[11px] text-fg-subtle">
              {s.pageCount} p. · {formatBytes(s.size)}
              {s.info.pdfVersion ? ` · PDF ${s.info.pdfVersion}` : ''}
              {s.info.generator ? ` · ${s.info.generator}` : ''}
            </p>
            {s.info.nonEmbeddedFonts.length > 0 && (
              <p className="mt-1.5 flex items-start gap-1.5 text-[11px] leading-snug text-warning">
                <AlertTriangle className="mt-px size-3 shrink-0" />
                Polices non incorporées : {s.info.nonEmbeddedFonts.slice(0, 4).join(', ')}
                {s.info.nonEmbeddedFonts.length > 4 ? '…' : ''}
              </p>
            )}
          </div>
        ))}
      </Section>
    </div>
  );
}
