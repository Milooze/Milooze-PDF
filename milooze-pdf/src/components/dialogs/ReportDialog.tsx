import { ClipboardList, FileSpreadsheet, FileText, Loader2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { downloadBlob } from '@/lib/download';
import { sanitizeFileName } from '@/lib/format';
import { getPrimarySource, useDoc } from '@/state/documentStore';
import { authorName } from '@/state/settingsStore';
import { toast } from '@/state/toastStore';
import { useUiStore } from '@/state/uiStore';
import { collectReview, reviewTotals, reviewWorkbook } from '@/export/reviewReport';

/** Rapport de relecture : synthèse, puis PDF mis en page ou classeur Excel. */
export function ReportDialog() {
  const open = useUiStore((s) => s.dialog === 'report');
  const doc = useDoc();
  const [busy, setBusy] = useState(false);
  const data = useMemo(() => (open && doc ? collectReview(doc, { fileName: getPrimarySource()?.name ?? '', reviewer: authorName() }) : null), [open, doc]);
  if (!open || !doc || !data) return null;
  const t = reviewTotals(data);
  const base = sanitizeFileName(`${doc.title} - rapport de relecture`);
  const close = () => useUiStore.getState().openDialog(null);

  const pdf = async () => {
    setBusy(true);
    try {
      const [{ reviewPdf }, { fontSpecFor }, { PdfTextWriter }, { ensureHbFont }] = await Promise.all([
        import('@/export/reviewReport'),
        import('@/export/compose'),
        import('@/export/fontWriter'),
        import('@/engine/fonts'),
      ]);
      await Promise.all([ensureHbFont('inter', 400, false), ensureHbFont('inter', 600, false)]);
      const bytes = await reviewPdf(
        { ...data, generatedAt: Date.now() },
        {
          writer: (out) => new PdfTextWriter(out),
          regular: fontSpecFor({ fontFamily: 'inter', fontWeight: 400, italic: false }),
          bold: fontSpecFor({ fontFamily: 'inter', fontWeight: 600, italic: false }),
        },
      );
      downloadBlob(bytes, `${base}.pdf`, 'application/pdf');
      toast.success(`${base}.pdf`, 'Rapport de relecture téléchargé.');
      close();
    } catch (err) {
      toast.error('Rapport impossible', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const xlsx = () => {
    downloadBlob(reviewWorkbook({ ...data, generatedAt: Date.now() }), `${base}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    toast.success(`${base}.xlsx`, 'Une feuille par rubrique : synthèse, pages, modifications, notes, tampons.');
    close();
  };

  const rows: [string, string][] = [
    ['Pages', `${t.pages} · ${t.approved} validée${t.approved > 1 ? 's' : ''}, ${t.review} à revoir, ${t.draft} brouillon${t.draft > 1 ? 's' : ''}`],
    ['Textes modifiés', t.changes ? `${t.changes} · ${t.ai} par Claude, ${t.changes - t.ai} à la main` : 'aucun'],
    ['Notes', t.notes ? `${t.notes} · ${t.notes - t.resolved} ouverte${t.notes - t.resolved > 1 ? 's' : ''}, ${t.resolved} résolue${t.resolved > 1 ? 's' : ''}` : 'aucune'],
    ['Tampons', t.stamps ? String(t.stamps) : 'aucun'],
    ['Autres annotations', t.annotations ? String(t.annotations) : 'aucune'],
  ];
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && close()}
      title="Rapport de relecture"
      description="Ce qui a été fait sur le document, page par page : statuts, textes modifiés (avant / après, à la main ou par Claude), notes et tampons."
      icon={<ClipboardList className="size-4" />}
      width={520}
      footer={
        <>
          <Button variant="secondary" icon={<FileSpreadsheet className="size-4" />} onClick={xlsx} disabled={busy}>
            Excel
          </Button>
          <Button variant="primary" icon={busy ? <Loader2 className="size-4 animate-spin" /> : <FileText className="size-4" />} onClick={() => void pdf()} disabled={busy}>
            Télécharger le PDF
          </Button>
        </>
      }
    >
      <dl className="divide-y divide-line rounded-lg border border-line">
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-baseline justify-between gap-4 px-3 py-2 text-[12.5px]">
            <dt className="text-fg-muted">{k}</dt>
            <dd className="text-right font-medium text-fg">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2.5 text-[11.5px] text-fg-subtle">Relecteur : {data.reviewer || '—'} (Paramètres). Le rapport n’inclut pas le document lui-même : exportez-le à part.</p>
    </Dialog>
  );
}
