import { Ruler } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { ColorPicker } from '@/components/ui/ColorPicker';
import { Label, Select, TextInput } from '@/components/ui/Field';
import { Row, Section } from '@/components/ui/Section';
import { COMMON_RATIOS, DEFAULT_SCALE, measureLabel, measureValue, scaleFromCalibration, scaleFromRatio } from '@/engine/measure';
import { setPageScale, updateElement } from '@/state/commands';
import { useDoc } from '@/state/documentStore';
import { toast } from '@/state/toastStore';
import type { MeasureElement, MeasureUnit, PageModel, PageScale } from '@/state/types';

const parseNumber = (s: string) => Number(s.replace(/\s/g, '').replace(',', '.'));

/** Mesure sélectionnée : valeur à l'échelle, étalonnage sur une cote connue, couleur. */
export function MeasureInspector({ el, page }: { el: MeasureElement; page: PageModel }) {
  const scale = page.scale ?? DEFAULT_SCALE;
  const [real, setReal] = useState('');
  const [unit, setUnit] = useState<MeasureUnit>(scale.unit);
  const calibrate = () => {
    const value = parseNumber(real);
    const next = scaleFromCalibration(measureValue(el), value, unit);
    if (!next) {
      toast.warning('Longueur invalide', 'Saisissez la longueur réelle de ce segment, par exemple 7718.');
      return;
    }
    setPageScale([page.id], next);
    setReal('');
    // Les raccourcis (outils) reviennent à la page.
    (document.activeElement as HTMLElement | null)?.blur();
    toast.success('Page étalonnée', `Toutes les mesures de la page suivent : ${next.label}.`);
  };
  return (
    <Section title={el.kind === 'distance' ? 'Distance' : 'Surface'} icon={<Ruler className="size-3.5" />}>
      <p className="text-[22px] font-semibold tracking-tight text-fg tabular-nums">{measureLabel(el, scale)}</p>
      <p className="-mt-1 text-[11px] text-fg-subtle">Échelle de la page : {scale.label}</p>
      {el.kind === 'distance' && (
        <div className="rounded-md border border-line bg-subtle p-2">
          <Label hint="cote connue">Étalonner sur ce segment</Label>
          <div className="flex items-center gap-1.5">
            <TextInput
              value={real}
              inputMode="decimal"
              placeholder="Longueur réelle"
              onChange={(e) => setReal(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') calibrate();
              }}
              className="flex-1"
            />
            <Select value={unit} onChange={(e) => setUnit(e.target.value as MeasureUnit)} className="w-[68px]">
              <option value="mm">mm</option>
              <option value="cm">cm</option>
              <option value="m">m</option>
            </Select>
            <Button size="sm" variant="primary" disabled={!real.trim()} onClick={calibrate}>
              OK
            </Button>
          </div>
          <p className="mt-1 text-[11px] leading-snug text-fg-subtle">Tracez la mesure sur une cote du plan, saisissez sa valeur : les autres mesures de la page s’ajustent.</p>
        </div>
      )}
      <div>
        <Label>Couleur</Label>
        <ColorPicker value={el.color} onChange={(c) => updateElement<MeasureElement>(el.id, (d) => void (d.color = c), 'Couleur de la mesure', `measure-color:${el.id}`)} />
      </div>
    </Section>
  );
}

/** Échelle de mesure de la page (plans) : échelle du plan ou étalonnage, unité, application à tout le document. */
export function PageScaleSection({ page }: { page: PageModel }) {
  const doc = useDoc();
  const scale = page.scale ?? DEFAULT_SCALE;
  const hasMeasures = page.elements.some((e) => e.type === 'measure');
  const ratio = /^1:(\d+(?:[.,]\d+)?)$/.exec(scale.label)?.[1];
  const set = (s: PageScale) => setPageScale([page.id], s);
  return (
    <Section title="Échelle de mesure" icon={<Ruler className="size-3.5" />} defaultOpen={hasMeasures || !!page.scale}>
      <Row>
        <div className="flex-1">
          <Label>Échelle du plan</Label>
          <Select value={ratio ?? 'custom'} onChange={(e) => e.target.value !== 'custom' && set(scaleFromRatio(Number(e.target.value), scale.unit))}>
            {!ratio && <option value="custom">{scale.label}</option>}
            {COMMON_RATIOS.map((r) => (
              <option key={r} value={r}>
                1:{r}
              </option>
            ))}
          </Select>
        </div>
        <div className="w-[76px]">
          <Label>Unité</Label>
          <Select value={scale.unit} onChange={(e) => set({ ...scale, unit: e.target.value as MeasureUnit })}>
            <option value="mm">mm</option>
            <option value="cm">cm</option>
            <option value="m">m</option>
          </Select>
        </div>
      </Row>
      <p className="text-[11px] leading-snug text-fg-subtle">Outil Mesure (K) : glissez d’un point à l’autre. Pour une échelle exacte, mesurez une cote connue puis saisissez sa valeur dans l’inspecteur.</p>
      {doc && doc.pages.length > 1 && (
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            setPageScale(
              doc.pages.map((p) => p.id),
              scale,
            );
            toast.success('Échelle appliquée', `${scale.label} sur les ${doc.pages.length} pages.`);
          }}
        >
          Appliquer à toutes les pages
        </Button>
      )}
    </Section>
  );
}
