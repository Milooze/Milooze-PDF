import { AnimatePresence, motion } from 'framer-motion';
import { useEffect } from 'react';
import { GridView } from '@/components/canvas/GridView';
import { ReviewBar } from '@/components/ai/ReviewBar';
import { MobileShell } from '@/components/mobile/MobileShell';
import { useIsMobile } from '@/hooks/useMedia';
import { cn } from '@/lib/cn';
import { ToolPalette } from '@/components/canvas/ToolPalette';
import { Workspace } from '@/components/canvas/Workspace';
import { CommandPalette } from '@/components/dialogs/CommandPalette';
import { ExportDialog } from '@/components/dialogs/ExportDialog';
import { PasswordDialog } from '@/components/dialogs/PasswordDialog';
import { SettingsDialog } from '@/components/dialogs/SettingsDialog';
import { ShortcutsDialog } from '@/components/dialogs/ShortcutsDialog';
import { SignatureDialog } from '@/components/dialogs/SignatureDialog';
import { DiffView } from '@/components/diff/DiffView';
import { RevisionView } from '@/components/diff/RevisionView';
import { SearchPanel } from '@/components/search/SearchPanel';
import { TableDialog, TablePickBanner } from '@/components/dialogs/TableDialog';
import { ReportDialog } from '@/components/dialogs/ReportDialog';
import { EmptyState, LoadingState } from '@/components/empty/EmptyState';
import { DropOverlay } from '@/components/layout/DropOverlay';
import { LeftSidebar } from '@/components/layout/LeftSidebar';
import { RightSidebar } from '@/components/layout/RightSidebar';
import { StatusBar } from '@/components/layout/StatusBar';
import { TopBar } from '@/components/layout/TopBar';
import { Toaster } from '@/components/ui/Toaster';
import { TooltipProvider } from '@/components/ui/Tooltip';
import { registerDocumentFonts } from '@/engine/fonts';
import { useAutosave } from '@/hooks/useAutosave';
import { useFormNotice } from '@/hooks/useFormNotice';
import { useShortcuts } from '@/hooks/useShortcuts';
import { useDoc, useDocStore } from '@/state/documentStore';
import { useSettings } from '@/state/settingsStore';
import { useRevision } from '@/state/revisionStore';
import { useUiStore } from '@/state/uiStore';

const panel = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: { duration: 0.18, ease: [0.22, 1, 0.36, 1] as const },
};

function CenterPane() {
  const doc = useDoc();
  const loading = useUiStore((s) => s.loading);
  const viewMode = useUiStore((s) => s.viewMode);
  const diffOpen = useUiStore((s) => s.diffOpen);
  const revisionOpen = useRevision((s) => !!s.reference);
  const mobile = useIsMobile();
  if (loading) return <LoadingState />;
  if (!doc) return <EmptyState />;
  const view = revisionOpen ? 'revision' : diffOpen ? 'diff' : viewMode;
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div key={view} className="relative size-full" {...panel}>
        {view === 'diff' && <DiffView />}
        {view === 'revision' && <RevisionView />}
        {view === 'grid' && <GridView />}
        {view === 'page' && (
          <>
            <Workspace />
            {/* Téléphone : barre de revue en bas, dans la zone du pouce. */}
            <div className={cn('pointer-events-none absolute inset-x-0 z-30 flex justify-center px-3', mobile ? 'bottom-[68px]' : 'top-3')}>
              <ReviewBar />
            </div>
            {!mobile && (
              <div className="pointer-events-none absolute inset-x-0 bottom-5 z-20 flex justify-center">
                <ToolPalette />
              </div>
            )}
            <div className={cn('pointer-events-none absolute z-40 flex', mobile ? 'inset-x-0 top-2 justify-center' : 'top-3 right-4')}>
              <SearchPanel />
            </div>
            <div className="pointer-events-none absolute inset-x-0 top-14 z-40 flex justify-center px-3">
              <TablePickBanner />
            </div>
          </>
        )}
      </motion.div>
    </AnimatePresence>
  );
}

export default function App() {
  const doc = useDoc();
  const theme = useSettings((s) => s.theme);
  const leftOpen = useUiStore((s) => s.leftOpen);
  const rightOpen = useUiStore((s) => s.rightOpen);
  const loading = useUiStore((s) => s.loading);
  const diffOpen = useUiStore((s) => s.diffOpen);
  const revisionOpen = useRevision((s) => !!s.reference);
  const comparing = diffOpen || revisionOpen;
  const mobile = useIsMobile();
  useShortcuts();
  useAutosave();
  useFormNotice();

  // Téléphone : la page s'ajuste à la largeur de l'écran.
  const primaryId = useDocStore((s) => s.primarySourceId);
  useEffect(() => {
    if (mobile && primaryId) useUiStore.getState().setFitMode('width');
  }, [mobile, primaryId]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    // Barre d'état du système (Android, PWA installée) assortie au thème.
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#F6F7FB' : theme === 'oled' ? '#000000' : '#0B0F17');
  }, [theme]);
  useEffect(() => {
    registerDocumentFonts();
  }, []);
  useEffect(() => {
    document.title = doc ? `${doc.title} — Milooze PDF` : 'Milooze PDF';
  }, [doc?.title, doc]);

  const showSidebars = !!doc && !loading;
  const dialogs = (
    <>
      <ExportDialog />
      <TableDialog />
      <ReportDialog />
      <SignatureDialog />
      <ShortcutsDialog />
      <SettingsDialog />
      <PasswordDialog />
      <CommandPalette />
      <DropOverlay />
      <Toaster />
    </>
  );
  if (mobile) {
    return (
      <TooltipProvider>
        <MobileShell center={<CenterPane />} />
        {dialogs}
      </TooltipProvider>
    );
  }
  return (
    <TooltipProvider>
      <div className="flex h-full flex-col bg-bg text-fg">
        <TopBar />
        <div className="flex min-h-0 flex-1">
          <AnimatePresence initial={false}>
            {showSidebars && leftOpen && !comparing && (
              <motion.div key="left" initial={{ width: 0, opacity: 0 }} animate={{ width: 184, opacity: 1 }} exit={{ width: 0, opacity: 0 }} transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }} className="overflow-hidden">
                <LeftSidebar />
              </motion.div>
            )}
          </AnimatePresence>
          <main className="relative min-w-0 flex-1">
            <CenterPane />
          </main>
          <AnimatePresence initial={false}>
            {showSidebars && rightOpen && !comparing && (
              <motion.div key="right" initial={{ width: 0, opacity: 0 }} animate={{ width: 292, opacity: 1 }} exit={{ width: 0, opacity: 0 }} transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }} className="overflow-hidden">
                <RightSidebar />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        <StatusBar />
      </div>
      {dialogs}
    </TooltipProvider>
  );
}
