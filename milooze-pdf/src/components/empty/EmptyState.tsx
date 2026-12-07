import { motion } from 'framer-motion';
import { FileUp, FolderOpen, GitCompareArrows, History, MousePointerClick, ShieldCheck, Sparkles, Stamp } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Kbd } from '@/components/ui/Kbd';
import { Skeleton } from '@/components/ui/Section';
import { relativeTime, plural } from '@/lib/format';
import { openFromPicker } from '@/state/fileActions';
import type { SessionMeta } from '@/state/persistence';
import { discardSession, openSample, readRecoverableSession, restoreSession } from '@/state/session';
import { useUiStore } from '@/state/uiStore';

const FEATURES = [
  { icon: <MousePointerClick className="size-4" />, title: 'Édition au clic', text: 'Corrigez le texte en place, typographie et débordements compris.' },
  { icon: <Stamp className="size-4" />, title: 'Relecture', text: 'Surlignage, notes, tampons, dessin et signature.' },
  { icon: <GitCompareArrows className="size-4" />, title: 'Diff IA ↔ humain', text: 'Ajouts, suppressions et décalages mis en évidence.' },
  { icon: <ShieldCheck className="size-4" />, title: 'Export pro', text: 'PDF Web, impression, PDF/A, OCR, Markdown et JSON.' },
];

export function LoadingState() {
  const loading = useUiStore((s) => s.loading);
  return (
    <div className="flex size-full items-center justify-center p-8">
      <div className="w-full max-w-[520px]">
        <div className="mb-6 flex items-end justify-center gap-4">
          {[0, 1, 2].map((i) => (
            <motion.div key={i} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.08 }}>
              <Skeleton className="rounded-sm" style={{ width: i === 1 ? 132 : 104, height: i === 1 ? 176 : 140 }} />
            </motion.div>
          ))}
        </div>
        <p className="text-center text-[13px] font-medium text-fg">{loading?.phase ?? 'Chargement…'}</p>
        <p className="mt-1 truncate text-center text-[12px] text-fg-muted">{loading?.fileName}</p>
        <div className="mx-auto mt-4 h-1 w-64 overflow-hidden rounded-full bg-line">
          <motion.div className="h-full rounded-full bg-accent" animate={{ width: `${Math.round((loading?.progress ?? 0.1) * 100)}%` }} transition={{ duration: 0.25 }} />
        </div>
      </div>
    </div>
  );
}

export function EmptyState() {
  const [recovery, setRecovery] = useState<SessionMeta | null>(null);
  useEffect(() => {
    let alive = true;
    void readRecoverableSession().then((m) => alive && setRecovery(m));
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div className="mz-scroll mz-workspace-grid flex size-full items-center justify-center overflow-y-auto p-8">
      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }} className="w-full max-w-[720px]">
        {recovery && (
          <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} className="mb-4 flex items-center gap-3 rounded-xl border border-accent/30 bg-accent-soft px-4 py-3">
            <History className="size-4 shrink-0 text-accent-fg" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium text-fg">Reprendre « {recovery.doc.title} »</p>
              <p className="text-[12px] text-fg-muted">
                {plural(recovery.doc.pages.length, 'page', 'pages')} · modifié {relativeTime(recovery.savedAt)}
              </p>
            </div>
            <Button size="sm" variant="ghost" onClick={() => void discardSession().then(() => setRecovery(null))}>
              Ignorer
            </Button>
            <Button size="sm" variant="primary" onClick={() => void restoreSession(recovery)}>
              Reprendre
            </Button>
          </motion.div>
        )}

        <div className="mz-glass relative overflow-hidden rounded-2xl border border-line px-8 py-12 text-center">
          <div className="pointer-events-none absolute -top-24 left-1/2 h-48 w-[480px] -translate-x-1/2 rounded-full bg-accent/20 blur-3xl" />
          <motion.div
            className="relative mx-auto mb-5 flex size-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#818CF8] to-[#6366F1] text-white shadow-[0_8px_30px_rgb(99_102_241/0.45)]"
            animate={{ y: [0, -4, 0] }}
            transition={{ duration: 3.2, repeat: Infinity, ease: 'easeInOut' }}
          >
            <FileUp className="size-6" />
          </motion.div>
          <h1 className="relative text-[22px] font-semibold tracking-tight text-fg">Déposez un PDF généré par IA</h1>
          <p className="relative mx-auto mt-2 max-w-[460px] text-[13.5px] leading-relaxed text-fg-muted">
            Relisez, corrigez et validez le document, comparez-le à sa version brute, puis exportez un livrable professionnel.
          </p>
          <div className="relative mt-7 flex flex-wrap items-center justify-center gap-2">
            <Button variant="primary" size="md" icon={<FolderOpen className="size-4" />} onClick={() => void openFromPicker()}>
              Choisir un fichier
            </Button>
            <Button variant="secondary" size="md" icon={<Sparkles className="size-4 text-violet" />} onClick={() => void openSample()}>
              Essayer avec un exemple
            </Button>
          </div>
          <p className="relative mt-4 flex items-center justify-center gap-1.5 text-[12px] text-fg-subtle">
            Glissez-déposez n’importe où · <Kbd keys="Mod+O" /> · PDF ou projet .milooze.json
          </p>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2 md:grid-cols-4">
          {FEATURES.map((f, i) => (
            <motion.div
              key={f.title}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.1 + i * 0.05 }}
              className="rounded-xl border border-line bg-panel/70 p-3.5"
            >
              <div className="mb-2 flex size-7 items-center justify-center rounded-lg bg-subtle text-accent-fg ring-1 ring-line">{f.icon}</div>
              <p className="text-[12.5px] font-medium text-fg">{f.title}</p>
              <p className="mt-0.5 text-[11.5px] leading-snug text-fg-muted">{f.text}</p>
            </motion.div>
          ))}
        </div>
      </motion.div>
    </div>
  );
}
