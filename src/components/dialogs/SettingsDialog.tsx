import { Check, Eye, EyeOff, KeyRound, Loader2, RefreshCw, Settings2, Trash2 } from 'lucide-react';
import { useState, useEffect } from 'react';
import { supportsServerFallback } from '@/ai/models';
import { useModelCatalog } from '@/hooks/useModelCatalog';
import { cn } from '@/lib/cn';
import { relativeTime } from '@/lib/format';
import { appVersion, autoUpdateCheck, canCheckUpdates, checkForUpdate, setAutoUpdateCheck } from '@/app/desktopUpdate';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Label, Segmented, Switch, TextInput } from '@/components/ui/Field';
import { clearSession } from '@/state/persistence';
import { useSettings } from '@/state/settingsStore';
import { toast } from '@/state/toastStore';
import { useUiStore } from '@/state/uiStore';

/** Application de bureau : version, vérification au démarrage, recherche immédiate. */
function UpdatesSection() {
  const [version, setVersion] = useState<string | null>(null);
  const [auto, setAuto] = useState(autoUpdateCheck);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    void appVersion().then(setVersion);
  }, []);
  if (!canCheckUpdates()) return null;
  return (
    <section className="space-y-3">
      <p className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">
        <RefreshCw className="size-3" /> Mises à jour
      </p>
      <div className="flex items-center justify-between gap-3">
        <p className="text-[12.5px] text-fg">
          Version installée : <span className="font-semibold tabular-nums">{version ?? '—'}</span>
        </p>
        <Button
          size="sm"
          variant="secondary"
          icon={checking ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
          disabled={checking}
          onClick={async () => {
            setChecking(true);
            await checkForUpdate(true);
            setChecking(false);
          }}
        >
          Rechercher maintenant
        </Button>
      </div>
      <Switch
        checked={auto}
        onCheckedChange={(v) => {
          setAuto(v);
          setAutoUpdateCheck(v);
        }}
        label="Vérifier au démarrage"
        description="Une fois par jour, l’application consulte la page des versions publiées (aucune donnée personnelle envoyée)."
      />
    </section>
  );
}

export function SettingsDialog() {
  const open = useUiStore((s) => s.dialog === 'settings');
  const setDialog = useUiStore((s) => s.openDialog);
  const s = useSettings();
  const [reveal, setReveal] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => setDialog(o ? 'settings' : null)}
      title="Paramètres"
      description="Préférences stockées localement sur cet appareil."
      icon={<Settings2 className="size-4" />}
      width={560}
      footer={
        <Button variant="primary" onClick={() => setDialog(null)}>
          Terminé
        </Button>
      }
    >
      <div className="space-y-6">
        <section className="space-y-3">
          <p className="text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">Relecteur</p>
          <div>
            <Label hint="signe les notes, tampons et signatures">Nom affiché</Label>
            <TextInput value={s.authorName} placeholder="Ex. : Camille Martin" onChange={(e) => s.setAuthorName(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
          </div>
          <div>
            <Label>Thème</Label>
            <Segmented
              value={s.theme}
              onChange={(t) => s.setTheme(t)}
              options={[
                { value: 'dark', label: 'Sombre' },
                { value: 'oled', label: 'Noir OLED', title: 'Noir pur : économise la batterie des écrans AMOLED' },
                { value: 'light', label: 'Clair' },
              ]}
              size="md"
            />
          </div>
          <Switch checked={s.autosave} onCheckedChange={s.setAutosave} label="Autosauvegarde de la session" description="Chaque modification est enregistrée dans le navigateur : rien n’est perdu en cas de fermeture." />
        </section>

        <UpdatesSection />

        <section className="space-y-3">
          <p className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">
            <KeyRound className="size-3" /> Révision IA (Claude)
          </p>
          <div>
            <Label hint="console.anthropic.com">Clé API Anthropic</Label>
            <div className="flex gap-1.5">
              <TextInput
                type={reveal ? 'text' : 'password'}
                value={s.apiKey}
                placeholder="sk-ant-…"
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => s.setApiKey(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
                className="font-mono"
              />
              <Button variant="secondary" size="sm" className="h-7 w-8 px-0" onClick={() => setReveal((r) => !r)} aria-label={reveal ? 'Masquer la clé' : 'Afficher la clé'}>
                {reveal ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              </Button>
            </div>
            <p className="mt-1.5 text-[11px] leading-snug text-fg-subtle">
              La clé reste dans ce navigateur et n’est envoyée qu’à api.anthropic.com lors d’une révision. Le texte du bloc sélectionné est transmis à Claude.
            </p>
          </div>
          <ModelPicker active={open} />
        </section>

        <section className="space-y-2">
          <p className="text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">Données locales</p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="danger"
              icon={<Trash2 className="size-3.5" />}
              onClick={async () => {
                await clearSession();
                toast.success('Session sauvegardée effacée');
              }}
            >
              Effacer la session sauvegardée
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                s.setApiKey('');
                toast.success('Clé API supprimée de cet appareil');
              }}
              disabled={!s.apiKey}
            >
              Oublier la clé API
            </Button>
          </div>
        </section>
      </div>
    </Dialog>
  );
}

function tokens(n: number | null): string | null {
  if (!n) return null;
  return n >= 1_000_000 ? `${n / 1_000_000} M jetons` : `${Math.round(n / 1000)} k jetons`;
}

/** Sélecteur de modèle : liste dynamique (API Models) ou liste par défaut. */
function ModelPicker({ active }: { active: boolean }) {
  const apiKey = useSettings((s) => s.apiKey);
  const selected = useSettings((s) => s.aiModel);
  const setModel = useSettings((s) => s.setAiModel);
  const catalog = useModelCatalog(active);
  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <Label hint={catalog.live ? `API Models · ${relativeTime(catalog.fetchedAt)}` : 'liste par défaut'}>Modèle</Label>
        <Button
          size="xs"
          variant="ghost"
          disabled={!apiKey || catalog.loading}
          icon={catalog.loading ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}
          onClick={catalog.refresh}
          title={apiKey ? 'Interroger l’API Models' : 'Ajoutez une clé API pour lister les modèles disponibles'}
        >
          Actualiser
        </Button>
      </div>
      <div role="radiogroup" aria-label="Modèle Claude" className="mz-scroll max-h-[208px] space-y-1 overflow-y-auto rounded-md border border-line bg-subtle p-1">
        {catalog.models.map((m) => {
          const on = m.id === selected;
          const meta = [tokens(m.contextWindow), m.effort ? 'effort' : null, supportsServerFallback(m.id) ? 'repli serveur' : null].filter(Boolean).join(' · ');
          return (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => setModel(m.id)}
              className={cn(
                'flex w-full items-start gap-2 rounded-[5px] px-2 py-1.5 text-left transition-colors',
                on ? 'bg-accent-soft text-fg ring-1 ring-accent/40' : 'text-fg-muted hover:bg-hover hover:text-fg',
              )}
            >
              <span className={cn('mt-0.5 flex size-3.5 shrink-0 items-center justify-center rounded-full border', on ? 'border-accent bg-accent text-white' : 'border-line-strong')}>
                {on && <Check className="size-2.5" strokeWidth={3} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-1.5 text-[12.5px] font-medium">
                  {m.label}
                  <span className="text-[11px] font-normal text-fg-subtle">— {m.hint}</span>
                  {m.lifecycle === 'deprecated' && <span className="rounded bg-amber/15 px-1 text-[10px] text-amber">obsolète</span>}
                </span>
                <span className="block truncate font-mono text-[10.5px] text-fg-subtle">
                  {m.id}
                  {meta && <span className="font-sans"> · {meta}</span>}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      {catalog.error ? (
        <p className="mt-1.5 text-[11px] leading-snug text-amber">Liste dynamique indisponible : {catalog.error}</p>
      ) : (
        !apiKey && <p className="mt-1.5 text-[11px] leading-snug text-fg-subtle">Avec une clé API, la liste est lue en direct depuis l’API Models (modèles accessibles à votre organisation).</p>
      )}
    </div>
  );
}
