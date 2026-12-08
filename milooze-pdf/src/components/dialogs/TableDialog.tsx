import { AnimatePresence, motion } from 'framer-motion';
import { ClipboardCopy, FileSpreadsheet, MousePointerSquareDashed, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Switch } from '@/components/ui/Field';
import { extractTable, tableToTsv } from '@/engine/tables';
import { extractPageText } from '@/engine/text';
import { downloadBlob } from '@/lib/download';
import { sanitizeFileName } from '@/lib/format';
import { buildXlsx } from '@/lib/xlsx';
import { useDoc } from '@/state/documentStore';
import { ocrKey, useOcrText } from '@/engine/ocrText';
import { toast } from '@/state/toastStore';
import { useUiStore } from '@/state/uiStore';

/** Bandeau du mode « encadrer un tableau » : consigne, page entière, annulation. */
export function TablePickBanner() {
  const on = useUiStore((s) => s.tablePick);
  const doc = useDoc();
  useEffect(() => {
    if (!on) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') useUiStore.getState().setTablePick(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [on]);
  const wholePage = async () => {
    const ui = useUiStore.getState();
    const index = Math.max(0, doc?.pages.findIndex((p) => p.id === ui.activePageId) ?? 0);
    const page = doc?.pages[index];
    if (!page?.source) return;
    const ocr = useOcrText.getState().pages[ocrKey(page.source.sourceId, page.source.index)];
    const text = ocr ?? (await extractPageText(page.source.sourceId, page.source.index).catch(() => null));
    const rows = text ? extractTable(text.fragments, { x: 0, y: 0, w: page.width, h: page.height }) : [];
    if (!rows.length) toast.info('Aucun texte sur cette page', 'Page scannée : lancez d’abord la reconnaissance du texte (inspecteur de page).');
    else ui.setTableResult({ pageIndex: index, rows });
  };
  return (
    <AnimatePresence>
      {on && (
        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          className="mz-glass pointer-events-auto flex max-w-[calc(100vw-24px)] items-center gap-2 rounded-full border border-success/40 py-1 pr-1 pl-3 shadow-lg shadow-black/20"
          data-page-ignore
        >
          <MousePointerSquareDashed className="size-4 shrink-0 text-success" />
          <span className="text-[12.5px] font-medium text-fg">Encadrez le tableau à extraire</span>
          <Button size="sm" variant="ghost" onClick={() => void wholePage()}>
            Toute la page
          </Button>
          <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} onClick={() => useUiStore.getState().setTablePick(false)}>
            Annuler
          </Button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Aperçu du tableau extrait : copie pour un tableur, ou fichier Excel. */
export function TableDialog() {
  const result = useUiStore((s) => s.tableResult);
  const doc = useDoc();
  const [header, setHeader] = useState(true);
  useEffect(() => {
    if (result) setHeader(true);
  }, [result]);
  const close = () => useUiStore.getState().setTableResult(null);
  if (!result) return null;
  const rows = result.rows;
  const cols = Math.max(...rows.map((r) => r.length));
  const base = sanitizeFileName(`${doc?.title ?? 'document'} - tableau p${result.pageIndex + 1}`);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(tableToTsv(rows));
      toast.success('Tableau copié', 'Collez-le dans Excel ou Google Sheets (Ctrl+V).');
    } catch {
      toast.error('Copie impossible', 'Le navigateur a refusé l’accès au presse-papiers : utilisez « Télécharger ».');
    }
  };
  const download = () => {
    const bytes = buildXlsx([{ name: `Page ${result.pageIndex + 1}`, rows, header }]);
    downloadBlob(bytes, `${base}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    toast.success(`${base}.xlsx`, `${rows.length} lignes × ${cols} colonnes`);
    close();
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && close()}
      title="Tableau extrait"
      description={`Page ${result.pageIndex + 1} · ${rows.length} ligne${rows.length > 1 ? 's' : ''} × ${cols} colonne${cols > 1 ? 's' : ''}. Vérifiez l’aperçu avant d’exporter.`}
      icon={<FileSpreadsheet className="size-4" />}
      width={760}
      footer={
        <>
          <div className="mr-auto">
            <Switch checked={header} onCheckedChange={setHeader} label="1re ligne = titres" />
          </div>
          <Button variant="ghost" onClick={() => useUiStore.getState().setTablePick(true)}>
            Autre zone
          </Button>
          <Button variant="secondary" icon={<ClipboardCopy className="size-4" />} onClick={() => void copy()}>
            Copier
          </Button>
          <Button variant="primary" icon={<FileSpreadsheet className="size-4" />} onClick={download}>
            Télécharger .xlsx
          </Button>
        </>
      }
    >
      <div className="mz-scroll max-h-[50vh] overflow-auto rounded-md border border-line">
        <table className="w-full border-collapse text-[12px]">
          <tbody>
            {rows.slice(0, 200).map((r, ri) => (
              <tr key={ri} className={ri === 0 && header ? 'bg-subtle font-semibold' : ri % 2 ? 'bg-subtle/40' : undefined}>
                <td className="border-r border-b border-line px-1.5 py-1 text-right text-[10.5px] text-fg-subtle tabular-nums select-none">{ri + 1}</td>
                {Array.from({ length: cols }, (_, ci) => (
                  <td key={ci} className="border-r border-b border-line px-2 py-1 whitespace-nowrap text-fg">
                    {r[ci] ?? ''}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > 200 && <p className="mt-2 text-[11px] text-fg-subtle">Aperçu des 200 premières lignes ; le fichier contient les {rows.length} lignes.</p>}
    </Dialog>
  );
}
