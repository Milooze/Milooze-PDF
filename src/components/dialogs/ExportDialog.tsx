import {
  AlertTriangle,
  Archive,
  Bookmark,
  Check,
  Eye,
  EyeOff,
  FileDown,
  Lock,
  FileJson,
  FileText,
  Globe,
  Plus,
  Printer,
  ScanText,
  Share2,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, IconButton } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Label, NumberField, Segmented, Select, Switch, TextInput } from '@/components/ui/Field';
import { chunk, formatPageRanges, parsePageRanges } from '@/lib/pageRange';
import { Kbd } from '@/components/ui/Kbd';
import { FORMAT_INFO, QUALITY_INFO } from '@/export/presets';
import { defaultBaseName, runExport, type ExportOutcome } from '@/export/runExport';
import { useIsMobile } from '@/hooks/useMedia';
import { downloadBlob } from '@/lib/download';
import { isNativeApp } from '@/lib/native';
import { canShareFile, shareFile } from '@/lib/share';
import { cn } from '@/lib/cn';
import { formatBytes } from '@/lib/format';
import { useDoc, useDocStore } from '@/state/documentStore';
import { allPresets, useSettings } from '@/state/settingsStore';
import { textOverflow } from '@/state/textOps';
import { coverPaints } from '@/diff/model';
import { toast } from '@/state/toastStore';
import type { ExportFormat, ExportQuality } from '@/state/types';
import { useUiStore } from '@/state/uiStore';

const FORMAT_ICONS: Record<ExportFormat, ReactNode> = {
  pdf: <FileDown className="size-4" />,
  'pdf-ocr': <ScanText className="size-4" />,
  markdown: <FileText className="size-4" />,
  json: <FileJson className="size-4" />,
};

const QUALITY_ICONS: Record<ExportQuality, ReactNode> = {
  web: <Globe className="size-4" />,
  print: <Printer className="size-4" />,
  archive: <Archive className="size-4" />,
};

function usePreflight() {
  const doc = useDoc();
  const sources = useDocStore((s) => s.sources);
  const settings = useSettings((s) => s.exportSettings);
  return useMemo(() => {
    const items: { level: 'warning' | 'info'; text: string }[] = [];
    if (!doc) return items;
    const isPdf = settings.format === 'pdf' || settings.format === 'pdf-ocr';
    const openNotes = doc.pages.flatMap((p) => p.elements).filter((e) => e.type === 'note' && !e.resolved).length;
    if (openNotes) {
      items.push({
        level: settings.includeComments ? 'info' : 'warning',
        text: settings.includeComments
          ? `${openNotes} note(s) de révision non résolue(s) seront incluses.`
          : `${openNotes} note(s) non résolue(s) — elles ne figureront pas dans l’export.`,
      });
    }
    const overflow = doc.pages.flatMap((p) => p.elements).filter((e) => e.type === 'text' && textOverflow(e).overflows).length;
    if (overflow) items.push({ level: 'warning', text: `${overflow} bloc(s) de texte débordent de leur zone d’origine.` });
    const toReview = doc.pages.filter((p) => p.status === 'review').length;
    if (toReview) items.push({ level: 'warning', text: `${toReview} page(s) encore marquée(s) « À réviser ».` });
    if (isPdf) {
      const masked = doc.pages.reduce((n, p) => n + (p.source ? coverPaints(p).length : 0), 0);
      if (masked && !settings.secureMasks) {
        items.push({ level: 'warning', text: `${masked} zone(s) masquée(s) : le texte d’origine reste présent (et extractible) sous les masques. Activez le caviardage sécurisé pour le supprimer.` });
      }
      const locked = Object.values(sources).filter((s) => !s.editable && doc.pages.some((p) => p.source?.sourceId === s.id));
      if (locked.length) items.push({ level: 'info', text: `${locked.map((s) => `« ${s.name} »`).join(', ')} sera recomposé en images 200 ppp (chiffré ou non standard).` });
      if (settings.quality === 'archive') {
        const fonts = [...new Set(Object.values(sources).flatMap((s) => s.info.nonEmbeddedFonts))];
        if (fonts.length) items.push({ level: 'warning', text: `Polices non incorporées dans la source : ${fonts.slice(0, 3).join(', ')}${fonts.length > 3 ? '…' : ''}. La conformité PDF/A ne peut être garantie.` });
      }
      if (settings.format === 'pdf-ocr') items.push({ level: 'info', text: 'OCR local (Tesseract, hors ligne) : comptez quelques secondes par page.' });
    }
    return items;
  }, [doc, sources, settings]);
}

function OptionCard({ active, onClick, icon, title, description }: { active: boolean; onClick: () => void; icon: ReactNode; title: string; description: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'flex flex-col items-start gap-1.5 rounded-lg border p-2.5 text-left transition-[border-color,background-color,box-shadow] duration-150',
        active ? 'border-accent/60 bg-accent-soft ring-1 ring-accent/30' : 'border-line bg-subtle hover:border-line-strong',
      )}
    >
      <span className={cn('flex items-center gap-1.5 text-[12.5px] font-medium', active ? 'text-accent-fg' : 'text-fg')}>
        {icon}
        {title}
      </span>
      <span className="text-[11px] leading-snug text-fg-muted">{description}</span>
    </button>
  );
}

export function ExportDialog() {
  const open = useUiStore((s) => s.dialog === 'export');
  const setDialog = useUiStore((s) => s.openDialog);
  const settings = useSettings((s) => s.exportSettings);
  const setSettings = useSettings((s) => s.setExportSettings);
  const custom = useSettings((s) => s.customPresets);
  const lastPresetId = useSettings((s) => s.lastPresetId);
  const applyPreset = useSettings((s) => s.applyPreset);
  const savePreset = useSettings((s) => s.savePreset);
  const deletePreset = useSettings((s) => s.deletePreset);
  const preflight = usePreflight();
  const [baseName, setBaseName] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ phase: '', ratio: 0 });
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<ExportOutcome | null>(null);
  const mobile = useIsMobile();
  const [presetName, setPresetName] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const presets = allPresets(custom);
  const isPdf = settings.format === 'pdf' || settings.format === 'pdf-ocr';
  const hasForms = useDocStore((s) => Object.values(s.sources).some((src) => src.info.hasForms));
  // Protection : jamais enregistrée dans les réglages (mot de passe en mémoire le temps de l'export).
  const [protect, setProtect] = useState(false);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [perms, setPerms] = useState({ print: true, copy: true, modify: false });
  const archive = settings.quality === 'archive';
  // Pages exportées : tout le document, ou une sélection (extraire), éventuellement en plusieurs fichiers.
  const doc = useDoc();
  const total = doc?.pages.length ?? 0;
  const [scope, setScope] = useState<'all' | 'custom'>('all');
  const [range, setRange] = useState('');
  const [split, setSplit] = useState<'one' | 'each' | 'ranges' | 'every'>('one');
  const [every, setEvery] = useState(5);
  const parsed = scope === 'custom' ? parsePageRanges(range, total) : null;
  const pageGroups: number[][] | undefined = (() => {
    const all = scope === 'all' ? Array.from({ length: total }, (_, i) => i) : (parsed?.pages ?? []);
    if (scope === 'all' && split === 'one') return undefined;
    if (!all.length) return undefined;
    if (!isPdf || split === 'one') return [all];
    if (split === 'each') return all.map((i) => [i]);
    if (split === 'every') return chunk(all, every);
    return scope === 'custom' && parsed ? parsed.groups : [all];
  })();
  const rangeInvalid = scope === 'custom' && !!parsed?.error;
  const fileCount = pageGroups?.length ?? 1;
  const protectActive = isPdf && protect && !archive;
  const protectInvalid = protectActive && !password && perms.print && perms.copy && perms.modify;

  useEffect(() => {
    if (open) {
      // Extraction demandée (menu d'une page, sélection de la grille) : pages présélectionnées.
      const preset = useUiStore.getState().exportPages;
      if (preset?.length) {
        setScope('custom');
        setRange(formatPageRanges(preset));
        setSplit('one');
        useUiStore.setState({ exportPages: null });
      } else {
        setScope('all');
        setSplit('one');
      }
      setBaseName(defaultBaseName());
      setProgress({ phase: '', ratio: 0 });
      setSaving(false);
      setResult(null);
    }
  }, [open]);

  const share = async (file: File) => {
    try {
      if (await shareFile(file, baseName)) toast.success('Fichier partagé');
    } catch (err) {
      toast.error('Partage impossible', err instanceof Error ? err.message : String(err));
    }
  };

  const doExport = async () => {
    if (busy || protectInvalid || rangeInvalid) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setBusy(true);
    try {
      // Sur mobile, le fichier est d'abord proposé au partage système (Mail,
      // Drive, Fichiers…) : le partage exige un nouveau geste de l'utilisateur.
      const shareFirst = mobile && (isNativeApp() || (typeof navigator.share === 'function' && typeof navigator.canShare === 'function'));
      const res = await runExport(settings, baseName, setProgress, ctrl.signal, {
        download: !shareFirst,
        protect: protectActive ? { userPassword: password, permissions: perms } : undefined,
        pageGroups,
      });
      for (const w of res.warnings) toast.warning('Point d’attention', w);
      if (shareFirst && canShareFile(res.file)) {
        setResult(res);
        return;
      }
      if (shareFirst) downloadBlob(res.file, res.fileName, res.file.type);
      setDialog(null);
      toast.success(
        `${res.fileName} exporté`,
        [formatBytes(res.size), ...res.details].join(' · '),
        canShareFile(res.file) ? { label: 'Partager', run: () => void share(res.file) } : undefined,
      );
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') toast.info('Export annulé');
      else {
        console.error('[export]', err);
        toast.error('Échec de l’export', err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  };

  if (result) {
    return (
      <Dialog
        open={open}
        onOpenChange={(o) => setDialog(o ? 'export' : null)}
        title="Export terminé"
        description={`${result.fileName} · ${formatBytes(result.size)}`}
        icon={<Check className="size-4" />}
        width={440}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialog(null)}>
              Fermer
            </Button>
            <Button variant="secondary" icon={<FileDown className="size-4" />} onClick={() => downloadBlob(result.file, result.fileName, result.file.type)}>
              Enregistrer
            </Button>
            <Button variant="primary" icon={<Share2 className="size-4" />} onClick={() => void share(result.file)}>
              Partager
            </Button>
          </>
        }
      >
        <div className="space-y-2 text-[12.5px] text-fg-muted">
          <p>Envoyez le fichier vers une autre application (Mail, Messages, Drive, Fichiers…) ou enregistrez-le sur l’appareil.</p>
          {result.details.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4 text-[12px] text-fg-subtle">
              {result.details.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          )}
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o && busy) abortRef.current?.abort();
        setDialog(o ? 'export' : null);
      }}
      title="Exporter"
      description="Choisissez un préréglage ou ajustez le format, la qualité et le contenu."
      icon={<FileDown className="size-4" />}
      width={860}
      bodyClassName="p-0"
      footer={
        <>
          {busy ? (
            <div className="mr-auto flex min-w-0 flex-1 items-center gap-3 pr-4">
              <div className="h-1.5 w-40 overflow-hidden rounded-full bg-line">
                <div className="h-full rounded-full bg-accent transition-[width] duration-200" style={{ width: `${Math.round(progress.ratio * 100)}%` }} />
              </div>
              <span className="truncate text-[12px] text-fg-muted">{progress.phase}</span>
            </div>
          ) : (
            <span className="mr-auto hidden items-center gap-1.5 text-[11.5px] text-fg-subtle sm:flex">
              <Kbd keys="Mod+Enter" /> pour exporter
            </span>
          )}
          <Button variant="ghost" onClick={() => (busy ? abortRef.current?.abort() : setDialog(null))}>
            {busy ? 'Interrompre' : 'Annuler'}
          </Button>
          <Button variant="primary" loading={busy} disabled={protectInvalid || rangeInvalid} icon={protectActive ? <Lock className="size-4" /> : <FileDown className="size-4" />} onClick={() => void doExport()}>
            {fileCount > 1 ? `Exporter ${fileCount} PDF (ZIP)` : `Exporter ${FORMAT_INFO[settings.format].ext.toUpperCase()}`}
          </Button>
        </>
      }
    >
      <div
        className="grid min-h-[460px] grid-cols-1 md:grid-cols-[250px_1fr]"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void doExport();
          }
        }}
      >
        <div className="border-b border-line bg-subtle p-3 md:border-r md:border-b-0">
          <p className="mb-2 px-1 text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">Préréglages</p>
          <div className="space-y-1">
            {presets.map((p) => (
              <div key={p.id} className="group relative">
                <button
                  type="button"
                  onClick={() => applyPreset(p.id)}
                  className={cn(
                    'w-full rounded-lg px-2.5 py-2 text-left transition-colors',
                    lastPresetId === p.id ? 'bg-accent-soft ring-1 ring-accent/30' : 'hover:bg-hover',
                  )}
                >
                  <span className="flex items-center gap-1.5 text-[12.5px] font-medium text-fg">
                    {lastPresetId === p.id ? <Check className="size-3.5 text-accent-fg" /> : <Bookmark className="size-3.5 text-fg-subtle" />}
                    {p.name}
                  </span>
                  <span className="mt-0.5 block pr-5 text-[11px] leading-snug text-fg-muted">{p.description || 'Préréglage personnalisé'}</span>
                </button>
                {!p.builtIn && (
                  <IconButton
                    size="sm"
                    label="Supprimer le préréglage"
                    className="absolute top-1.5 right-1 opacity-0 group-hover:opacity-100 hover:text-danger"
                    onClick={() => deletePreset(p.id)}
                  >
                    <Trash2 className="size-3.5" />
                  </IconButton>
                )}
              </div>
            ))}
          </div>
          <div className="mt-3 border-t border-line pt-3">
            {saving ? (
              <div className="space-y-2">
                <TextInput autoFocus placeholder="Nom du préréglage" value={presetName} onChange={(e) => setPresetName(e.target.value)} onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter' && presetName.trim()) {
                    savePreset(presetName, `${FORMAT_INFO[settings.format].label} · ${isPdf ? QUALITY_INFO[settings.quality].label : 'données'}`);
                    setSaving(false);
                    setPresetName('');
                  }
                }} />
                <div className="flex gap-1.5">
                  <Button
                    size="xs"
                    variant="primary"
                    disabled={!presetName.trim()}
                    onClick={() => {
                      savePreset(presetName, `${FORMAT_INFO[settings.format].label} · ${isPdf ? QUALITY_INFO[settings.quality].label : 'données'}`);
                      setSaving(false);
                      setPresetName('');
                      toast.success('Préréglage enregistré');
                    }}
                  >
                    Enregistrer
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setSaving(false)}>
                    Annuler
                  </Button>
                </div>
              </div>
            ) : (
              <Button size="sm" variant="ghost" className="w-full justify-start" icon={<Plus className="size-3.5" />} onClick={() => setSaving(true)}>
                Enregistrer les réglages actuels
              </Button>
            )}
          </div>
        </div>

        <div className="space-y-5 p-5">
          <div>
            <Label>Format</Label>
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
              {(Object.keys(FORMAT_INFO) as ExportFormat[]).map((f) => (
                <OptionCard key={f} active={settings.format === f} onClick={() => setSettings({ format: f })} icon={FORMAT_ICONS[f]} title={FORMAT_INFO[f].label} description={FORMAT_INFO[f].description} />
              ))}
            </div>
          </div>

          {isPdf && (
            <div>
              <Label>Qualité et compression</Label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {(Object.keys(QUALITY_INFO) as ExportQuality[]).map((q) => (
                  <OptionCard key={q} active={settings.quality === q} onClick={() => setSettings({ quality: q })} icon={QUALITY_ICONS[q]} title={QUALITY_INFO[q].label} description={QUALITY_INFO[q].description} />
                ))}
              </div>
            </div>
          )}

          <div>
            <Label>Pages</Label>
            <Segmented
              value={scope}
              onChange={(v) => setScope(v)}
              options={[
                { value: 'all', label: `Tout le document (${total})` },
                { value: 'custom', label: 'Pages choisies' },
              ]}
            />
            {scope === 'custom' && (
              <div className="mt-2">
                <TextInput
                  value={range}
                  autoFocus={!range}
                  onChange={(e) => setRange(e.target.value)}
                  onKeyDown={(e) => e.stopPropagation()}
                  placeholder="ex. 1-3, 5, 8-"
                  aria-label="Pages à exporter"
                />
                <p className={cn('mt-1 text-[11px]', rangeInvalid ? 'text-warning' : 'text-fg-subtle')}>
                  {rangeInvalid ? parsed!.error : `${parsed!.pages.length} page${parsed!.pages.length > 1 ? 's' : ''} : ${formatPageRanges(parsed!.pages)}`}
                </p>
              </div>
            )}
            {isPdf && (
              <div className="mt-2 grid grid-cols-1 items-end gap-2 sm:grid-cols-[1fr_auto]">
                <div>
                  <Label>Fichiers</Label>
                  <Select value={split} onChange={(e) => setSplit(e.target.value as typeof split)}>
                    <option value="one">Un seul PDF</option>
                    <option value="each">Un PDF par page</option>
                    <option value="every">Un PDF toutes les N pages</option>
                    {scope === 'custom' && <option value="ranges">Un PDF par plage saisie</option>}
                  </Select>
                </div>
                {split === 'every' && <NumberField label="N" value={every} min={1} max={Math.max(1, total)} step={1} onChange={(v) => setEvery(Math.max(1, Math.round(v)))} />}
              </div>
            )}
            {fileCount > 1 && <p className="mt-1 text-[11px] text-fg-subtle">{fileCount} fichiers PDF réunis dans une archive .zip.</p>}
          </div>

          {settings.format === 'pdf-ocr' && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Langue du texte</Label>
                <Select value={settings.ocrLanguage} onChange={(e) => setSettings({ ocrLanguage: e.target.value as 'fra' })}>
                  <option value="fra">Français</option>
                  <option value="eng">Anglais</option>
                  <option value="fra+eng">Français + anglais</option>
                </Select>
              </div>
              <div className="pt-5">
                <Switch checked={settings.ocrAllPages} onCheckedChange={(v) => setSettings({ ocrAllPages: v })} label="Toutes les pages" description="Sinon, seules les pages sans texte sont traitées." />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
            <div>
              <Label>Annotations</Label>
              <Switch checked={settings.includeComments} onCheckedChange={(v) => setSettings({ includeComments: v })} label="Notes de révision" description={isPdf ? (settings.quality === 'archive' ? 'Aplaties (PDF/A)' : 'Commentaires PDF natifs') : undefined} />
              <Switch checked={settings.includeMarkup} onCheckedChange={(v) => setSettings({ includeMarkup: v })} label="Surlignages et dessins" />
              <Switch checked={settings.includeStamps} onCheckedChange={(v) => setSettings({ includeStamps: v })} label="Tampons" />
            </div>
            <div>
              <Label>Image de marque</Label>
              <Switch checked={settings.applyBranding} onCheckedChange={(v) => setSettings({ applyBranding: v })} label="En-têtes, pieds et numéros" />
              <Switch checked={settings.applyWatermark} onCheckedChange={(v) => setSettings({ applyWatermark: v })} label="Filigrane" />
              <p className="mt-1 text-[11px] text-fg-subtle">Les corrections de texte, images, masques et signatures sont toujours incluses.</p>
            </div>
          </div>

          {isPdf && hasForms && (
            <div className="rounded-lg border border-line bg-subtle px-3 py-2">
              <Switch
                checked={!!settings.flattenForms || settings.quality === 'archive'}
                disabled={settings.quality === 'archive'}
                onCheckedChange={(v) => setSettings({ flattenForms: v })}
                label="Figer le formulaire"
                description={
                  settings.quality === 'archive'
                    ? 'Toujours figé en archivage PDF/A.'
                    : 'Les valeurs saisies font partie de la page et ne sont plus modifiables. Sinon, le formulaire reste remplissable dans le PDF exporté.'
                }
              />
            </div>
          )}

          {isPdf && (
            <div className="rounded-lg border border-line bg-subtle px-3 py-2">
              <Switch
                checked={protectActive}
                disabled={archive}
                onCheckedChange={setProtect}
                label={
                  <span className="inline-flex items-center gap-1.5">
                    <Lock className="size-3.5" /> Protéger le PDF
                  </span>
                }
                description={archive ? 'Indisponible en archivage : le PDF/A interdit le chiffrement.' : 'Chiffrement AES-256 : mot de passe d’ouverture et droits (impression, copie, modification).'}
              />
              {protectActive && (
                <div className="mt-2 space-y-2 border-t border-line pt-2">
                  <div>
                    <Label hint="facultatif">Mot de passe d’ouverture</Label>
                    <div className="flex items-center gap-1.5">
                      <TextInput
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        autoComplete="new-password"
                        onChange={(e) => setPassword(e.target.value)}
                        onKeyDown={(e) => e.stopPropagation()}
                        placeholder="Sans mot de passe : seuls les droits s’appliquent"
                        className="flex-1"
                      />
                      <IconButton size="sm" label={showPassword ? 'Masquer' : 'Afficher'} onClick={() => setShowPassword((v) => !v)}>
                        {showPassword ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                      </IconButton>
                    </div>
                    {password && <p className="mt-1 text-[11px] text-warning">Notez-le : sans lui, le fichier exporté ne pourra plus être ouvert (votre projet Milooze reste modifiable).</p>}
                  </div>
                  <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-3">
                    <Switch checked={perms.print} onCheckedChange={(v) => setPerms((p) => ({ ...p, print: v }))} label="Impression" />
                    <Switch checked={perms.copy} onCheckedChange={(v) => setPerms((p) => ({ ...p, copy: v }))} label="Copie du texte" />
                    <Switch checked={perms.modify} onCheckedChange={(v) => setPerms((p) => ({ ...p, modify: v }))} label="Modification" />
                  </div>
                  {protectInvalid && <p className="text-[11px] text-fg-subtle">Ajoutez un mot de passe ou retirez un droit pour protéger le fichier.</p>}
                </div>
              )}
            </div>
          )}

          {isPdf && (
            <div className="rounded-lg border border-line bg-subtle px-3 py-2">
              <Switch
                checked={settings.secureMasks}
                onCheckedChange={(v) => setSettings({ secureMasks: v })}
                label="Caviardage sécurisé"
                description="Les pages comportant des masques sont recomposées en image 200 ppp : le texte caché disparaît réellement du fichier. Combinez avec l’OCR pour garder ces pages interrogeables."
              />
            </div>
          )}

          <div>
            <Label>Nom du fichier</Label>
            <div className="flex items-center gap-2">
              <TextInput value={baseName} onChange={(e) => setBaseName(e.target.value)} onKeyDown={(e) => e.stopPropagation()} className="flex-1" />
              <TextInput value={settings.fileSuffix} onChange={(e) => setSettings({ fileSuffix: e.target.value })} onKeyDown={(e) => e.stopPropagation()} placeholder="suffixe" className="w-28" />
              <span className="text-[12px] text-fg-subtle">.{FORMAT_INFO[settings.format].ext}</span>
            </div>
          </div>

          {preflight.length > 0 && (
            <div className="space-y-1.5 rounded-lg border border-line bg-subtle p-3">
              <p className="text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">Contrôle avant export</p>
              {preflight.map((item, i) => (
                <p key={i} className="flex items-start gap-2 text-[12px] leading-snug text-fg-muted">
                  <AlertTriangle className={cn('mt-0.5 size-3.5 shrink-0', item.level === 'warning' ? 'text-warning' : 'text-fg-subtle')} />
                  {item.text}
                </p>
              ))}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
