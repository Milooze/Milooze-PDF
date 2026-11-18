import { CheckCircle2, CircleDashed, Copy, Crop, FileSpreadsheet, FileText, Ruler, FilePlus2, Highlighter, ImageIcon, MessageSquarePlus, MessageSquareText, PenLine, RotateCcw, RotateCw, Sparkles, Square, Stamp, Trash2, TriangleAlert, Type, Link2 } from 'lucide-react';
import { useMemo, useState, type ReactNode, useEffect } from 'react';
import { Button, IconButton } from '@/components/ui/Button';
import { Label, NumberField, Segmented, TextArea } from '@/components/ui/Field';
import { EmptyHint, Row, Section } from '@/components/ui/Section';
import { detectContentBounds, getPageCanvas } from '@/engine/canvasRegistry';
import { finalSize, hasCrop } from '@/engine/geometry';
import { ocrKey, recognizePageText, useOcrText } from '@/engine/ocrText';
import { THIN_TEXT_LAYER, usePageText } from '@/hooks/usePageText';
import { usePageForms } from '@/hooks/usePageForms';
import { clearFormValues } from '@/state/formActions';
import { Switch } from '@/components/ui/Field';
import { PageScaleSection } from './MeasureInspector';
import { cn } from '@/lib/cn';
import { formatPageSize } from '@/lib/format';
import { addElement, elementName, insertBlankPage, rotatePages, setPageCrop, setPageStatus } from '@/state/commands';
import { useDoc, useDocStore } from '@/state/documentStore';
import { createNote } from '@/state/factories';
import { deletePagesWithUndo, duplicatePagesWithFeedback } from '@/state/pageActions';
import { modelInfo } from '@/ai/models';
import { acceptAll, cancelPageReview, rejectAll, reviewPage, useAiStore } from '@/state/aiStore';
import { revisionStats } from '@/state/revisions';
import { authorName, useSettings } from '@/state/settingsStore';
import { toast } from '@/state/toastStore';
import type { Margins, PageElement, PageModel, TextElement } from '@/state/types';
import { linkUrls, unlinkedUrls } from '@/state/linkActions';
import { useUiStore } from '@/state/uiStore';

export function PageAiSection({ page }: { page: PageModel }) {
  const running = useAiStore((s) => !!s.reviews[page.id]);
  const proposals = useAiStore((s) => s.proposals);
  const pending = useMemo(() => proposals.filter((p) => p.pageId === page.id), [proposals, page.id]);
  const apiKey = useSettings((s) => s.apiKey);
  const model = useSettings((s) => modelInfo(s.aiModel, s.aiModels).label);
  const [instruction, setInstruction] = useState('');
  const texts = page.elements.filter((e): e is TextElement => e.type === 'text');
  const stats = revisionStats(texts);
  return (
    <Section title="Révision IA de la page" icon={<Sparkles className="size-3.5 text-violet" />}>
      <p className="text-[11.5px] leading-snug text-fg-muted">
        Claude relit tous les blocs de la page ; chaque correction apparaît sur la page en « Ancien / Nouveau », à valider en un clic.
      </p>
      <TextArea
        value={instruction}
        rows={2}
        placeholder="Consigne (facultatif) : par défaut, relecture orthographique et retrait des tics d’IA"
        onChange={(e) => setInstruction(e.target.value)}
        onKeyDown={(e) => e.stopPropagation()}
        disabled={running}
      />
      {running ? (
        <Button size="sm" variant="secondary" className="w-full" icon={<Square className="size-3" />} onClick={() => cancelPageReview(page.id)}>
          Arrêter la relecture
        </Button>
      ) : (
        <Button
          size="sm"
          variant="primary"
          className="w-full"
          icon={<Sparkles className="size-3.5" />}
          onClick={() => void reviewPage(page, instruction.trim() || undefined)}
          title={apiKey ? `Modèle : ${model}` : 'Clé API requise'}
        >
          Réviser la page avec Claude
        </Button>
      )}
      {pending.length > 0 && (
        <div className="flex items-center gap-1.5 rounded-md border border-violet/25 bg-violet/10 px-2 py-1.5">
          <span className="flex-1 text-[11.5px] text-fg">
            {pending.length} proposition{pending.length > 1 ? 's' : ''} en attente
          </span>
          <Button size="xs" variant="primary" icon={<CheckCircle2 className="size-3" />} onClick={() => void acceptAll(page.id)}>
            Tout accepter
          </Button>
          <Button size="xs" variant="ghost" onClick={() => rejectAll(page.id)}>
            Rejeter
          </Button>
        </div>
      )}
      {stats.modified > 0 && (
        <p className="text-[11px] text-fg-subtle">
          {stats.modified} bloc{stats.modified > 1 ? 's' : ''} modifié{stats.modified > 1 ? 's' : ''} · {stats.ai} par Claude · {stats.human} à la main
        </p>
      )}
    </Section>
  );
}

const ICONS: Record<PageElement['type'], ReactNode> = {
  text: <Type className="size-3.5" />,
  markup: <Highlighter className="size-3.5" />,
  note: <MessageSquareText className="size-3.5" />,
  stamp: <Stamp className="size-3.5" />,
  ink: <PenLine className="size-3.5" />,
  image: <ImageIcon className="size-3.5" />,
  shape: <Square className="size-3.5" />,
  measure: <Ruler className="size-3.5" />,
  link: <Link2 className="size-3.5" />,
};

function describe(el: PageElement): string {
  switch (el.type) {
    case 'text':
      return el.text.trim().slice(0, 48) || '(vide)';
    case 'note':
      return el.text.trim().slice(0, 48) || '(note vide)';
    case 'stamp':
      return el.label;
    case 'link':
      return el.target.kind === 'url' ? el.target.url.replace(/^(https?:\/\/|mailto:)/, '') || 'Lien sans adresse' : 'Lien vers une page';
    default:
      return elementName(el);
  }
}

/** Adresses web écrites sur la page et pas encore cliquables : un bouton les relie toutes. */
function UrlLinksButton({ page }: { page: PageModel }) {
  const [count, setCount] = useState(0);
  const links = page.elements.filter((e) => e.type === 'link').length;
  useEffect(() => {
    let alive = true;
    void unlinkedUrls(page).then((u) => alive && setCount(u.length));
    return () => {
      alive = false;
    };
  }, [page, links]);
  if (!count) return null;
  return (
    <Button size="sm" variant="subtle" icon={<Link2 className="size-3.5" />} onClick={() => void linkUrls([page.id])}>
      Rendre {count} adresse{count > 1 ? 's' : ''} web cliquable{count > 1 ? 's' : ''}
    </Button>
  );
}

/**
 * Page scannée (sans couche texte) : reconnaissance du texte à la demande,
 * pour rendre ses blocs modifiables comme ceux d'un PDF natif.
 */
function OcrButton({ page }: { page: PageModel }) {
  const text = usePageText(page.source);
  const key = page.source ? ocrKey(page.source.sourceId, page.source.index) : '';
  const running = useOcrText((s) => !!s.running[key]);
  const done = useOcrText((s) => !!s.pages[key]);
  const lang = useSettings((s) => s.exportSettings.ocrLanguage);
  if (!page.source || !text || text.charCount >= THIN_TEXT_LAYER) return null;
  if (done) {
    return (
      <p className="text-[11px] text-fg-subtle">
        Texte reconnu par OCR : {text.blocks.length} bloc{text.blocks.length > 1 ? 's' : ''} modifiable{text.blocks.length > 1 ? 's' : ''} (outil Texte).
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <Button
        size="sm"
        variant="primary"
        className="w-full"
        icon={<Type className="size-3.5" />}
        disabled={running}
        onClick={() => void recognizePageText(page.source!.sourceId, page.source!.index, lang).catch(() => undefined)}
      >
        {running ? 'Reconnaissance en cours…' : 'Reconnaître le texte (OCR)'}
      </Button>
      <p className="text-[11px] text-fg-subtle">Page sans couche texte (scan, image) : l’OCR en fait des blocs modifiables.</p>
    </div>
  );
}

/** Formulaire de la page : nombre de champs, mise en évidence, effacement des saisies. */
function FormSection({ page }: { page: PageModel }) {
  const widgets = usePageForms(page.source);
  const show = useUiStore((s) => s.showFormFields);
  const setShow = useUiStore((s) => s.setShowFormFields);
  const sourceId = page.source?.sourceId;
  const filled = useDocStore((s) => Object.keys(s.history?.present.formValues ?? {}).filter((k) => sourceId && k.startsWith(`${sourceId}::`)).length);
  if (!widgets.length || !sourceId) return null;
  const fields = new Set(widgets.map((w) => w.fieldName)).size;
  return (
    <Section title="Formulaire" icon={<FileText className="size-3.5" />}>
      <p className="text-[12px] leading-snug text-fg-muted">
        {fields} champ{fields > 1 ? 's' : ''} sur cette page. Cliquez dans un champ pour le remplir ; les valeurs sont écrites dans le PDF exporté.
      </p>
      <Switch checked={show} onCheckedChange={setShow} label="Mettre les champs en évidence" />
      {filled > 0 && (
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            const n = clearFormValues(sourceId);
            if (n) toast.info(`${n} saisie${n > 1 ? 's' : ''} effacée${n > 1 ? 's' : ''}`, 'Valeurs d’origine du formulaire rétablies.');
          }}
        >
          Effacer les {filled} saisie{filled > 1 ? 's' : ''}
        </Button>
      )}
    </Section>
  );
}

function CropSection({ page }: { page: PageModel }) {
  const set = (k: keyof Margins, v: number) => setPageCrop(page.id, { ...page.crop, [k]: v }, `crop:${page.id}`);
  const auto = () => {
    const entry = getPageCanvas(page.id);
    if (!entry) {
      toast.info('Page non rendue', 'Faites défiler jusqu’à la page puis réessayez.');
      return;
    }
    const b = detectContentBounds(entry);
    if (!b) {
      toast.info('Page vide', 'Aucun contenu détecté à conserver.');
      return;
    }
    const pad = 14;
    setPageCrop(page.id, {
      top: Math.max(0, b.y - pad),
      left: Math.max(0, b.x - pad),
      bottom: Math.max(0, page.height - (b.y + b.h) - pad),
      right: Math.max(0, page.width - (b.x + b.w) - pad),
    });
    toast.success('Marges blanches rognées', 'Recadrage ajustable dans l’inspecteur.');
  };
  return (
    <Section title="Recadrage" icon={<Crop className="size-3.5" />}>
      <Row>
        <NumberField label="H" value={page.crop.top} min={0} max={page.height - 36} unit="pt" onChange={(v) => set('top', v)} />
        <NumberField label="B" value={page.crop.bottom} min={0} max={page.height - 36} unit="pt" onChange={(v) => set('bottom', v)} />
        <NumberField label="G" value={page.crop.left} min={0} max={page.width - 36} unit="pt" onChange={(v) => set('left', v)} />
        <NumberField label="D" value={page.crop.right} min={0} max={page.width - 36} unit="pt" onChange={(v) => set('right', v)} />
      </Row>
      <div className="flex gap-1.5">
        <Button size="xs" variant="subtle" className="flex-1" onClick={auto} disabled={!page.source}>
          Rogner les marges blanches
        </Button>
        <Button size="xs" variant="ghost" disabled={!hasCrop(page.crop)} onClick={() => setPageCrop(page.id, { top: 0, right: 0, bottom: 0, left: 0 })}>
          Réinitialiser
        </Button>
      </div>
    </Section>
  );
}

function ReviewRequest({ page }: { page: PageModel }) {
  const [text, setText] = useState('');
  return (
    <Section title="Demande de révision" icon={<MessageSquarePlus className="size-3.5" />} defaultOpen={false}>
      <TextArea
        value={text}
        rows={3}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.stopPropagation()}
        placeholder="Consigne à renvoyer à l’IA pour cette page…"
      />
      <Button
        size="sm"
        variant="subtle"
        className="w-full"
        disabled={!text.trim()}
        onClick={() => {
          addElement(page.id, createNote(page.width - 40, 40, authorName(), `Révision demandée : ${text.trim()}`, '#8B5CF6'), 'Demande de révision');
          setText('');
          setPageStatus([page.id], 'review');
        }}
      >
        Épingler sur la page
      </Button>
      <p className="text-[11px] leading-snug text-fg-subtle">La consigne est ajoutée comme note violette et la page passe « À réviser ».</p>
    </Section>
  );
}

export function PageInspector() {
  const doc = useDoc();
  const activeId = useUiStore((s) => s.activePageId);
  const sources = useDocStore((s) => s.sources);
  if (!doc) return null;
  const index = Math.max(0, doc.pages.findIndex((p) => p.id === activeId));
  const page = doc.pages[index];
  if (!page) return <EmptyHint title="Aucune page" />;
  const f = finalSize(page);
  const source = page.source ? sources[page.source.sourceId] : null;
  return (
    <div>
      <div className="border-b border-line px-3 py-3">
        <div className="flex items-baseline justify-between">
          <p className="text-[13px] font-semibold text-fg">
            Page {index + 1} <span className="font-normal text-fg-subtle">/ {doc.pages.length}</span>
          </p>
          <span className="text-[11px] text-fg-subtle">{formatPageSize(f.w, f.h)}</span>
        </div>
        <p className="mt-0.5 truncate text-[11.5px] text-fg-muted">
          {source ? `Page ${page.source!.index + 1} de « ${source.name} »` : (page.label ?? 'Page vierge')}
        </p>
      </div>

      <FormSection page={page} />

      <PageAiSection page={page} />

      <PageScaleSection page={page} />

      <Section title="Statut de relecture">
        <Segmented
          value={page.status}
          onChange={(v) => setPageStatus([page.id], v)}
          options={[
            { value: 'draft', label: <span className="flex items-center gap-1 whitespace-nowrap"><CircleDashed className="size-3" />Brouillon</span> },
            { value: 'review', label: <span className="flex items-center gap-1 whitespace-nowrap"><TriangleAlert className="size-3 text-warning" />À revoir</span>, title: 'À réviser' },
            { value: 'approved', label: <span className="flex items-center gap-1 whitespace-nowrap"><CheckCircle2 className="size-3 text-success" />Validée</span>, title: 'Approuvée' },
          ]}
        />
      </Section>

      <Section title="Orientation">
        <div className="flex items-center gap-2">
          <Button size="sm" variant="subtle" icon={<RotateCcw className="size-3.5" />} onClick={() => rotatePages([page.id], -90)}>
            −90°
          </Button>
          <Button size="sm" variant="subtle" icon={<RotateCw className="size-3.5" />} onClick={() => rotatePages([page.id], 90)}>
            +90°
          </Button>
          <span className="ml-auto text-[12px] text-fg-muted tabular-nums">{page.rotation}°</span>
        </div>
      </Section>

      <CropSection page={page} />

      <Section title={`Éléments (${page.elements.length})`}>
        {page.elements.length ? (
          <ul className="-mx-1 space-y-0.5">
            {[...page.elements].reverse().map((el) => (
              <li key={el.id}>
                <button
                  type="button"
                  onClick={() => {
                    useUiStore.getState().selectElements([el.id], page.id);
                    useUiStore.getState().scrollToPage(page.id, el.id);
                  }}
                  className="flex h-7 w-full items-center gap-2 rounded-md px-1.5 text-left text-[12px] text-fg-muted hover:bg-hover hover:text-fg"
                >
                  <span className={cn('text-fg-subtle', el.type === 'note' && !el.resolved && 'text-warning')}>{ICONS[el.type]}</span>
                  <span className="truncate">{describe(el)}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[12px] leading-relaxed text-fg-subtle">
            Double-cliquez sur un texte pour le corriger, ou choisissez un outil dans la palette en bas de l’écran.
          </p>
        )}
      </Section>

      <ReviewRequest page={page} />

      <Section title="Page">
        <OcrButton page={page} />
        <UrlLinksButton page={page} />
        <Button size="sm" variant="subtle" icon={<FileSpreadsheet className="size-3.5" />} onClick={() => useUiStore.getState().setTablePick(true)} disabled={!page.source}>
          Exporter un tableau vers Excel
        </Button>
        <div className="grid grid-cols-2 gap-1.5">
          <Button size="sm" variant="subtle" icon={<Copy className="size-3.5" />} onClick={() => duplicatePagesWithFeedback([page.id])}>
            Dupliquer
          </Button>
          <Button size="sm" variant="subtle" icon={<FilePlus2 className="size-3.5" />} onClick={() => insertBlankPage(index + 1)}>
            Page vierge
          </Button>
        </div>
        <div className="flex items-center justify-between">
          <Label className="mb-0">Supprimer cette page</Label>
          <IconButton size="sm" label="Supprimer la page" disabled={doc.pages.length < 2} className="hover:bg-danger/10 hover:text-danger" onClick={() => deletePagesWithUndo([page.id])}>
            <Trash2 className="size-3.5" />
          </IconButton>
        </div>
      </Section>
    </div>
  );
}
