import { Dialog as D } from 'radix-ui';
import { AnimatePresence, motion } from 'framer-motion';
import { CornerDownLeft, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { availableActions, type AppAction } from '@/app/actions';
import { Kbd } from '@/components/ui/Kbd';
import { cn } from '@/lib/cn';
import { useUiStore } from '@/state/uiStore';

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function score(a: AppAction, q: string): number {
  if (!q) return 1;
  const hay = norm(`${a.label} ${a.group} ${a.keywords ?? ''}`);
  const words = norm(q).split(/\s+/).filter(Boolean);
  if (!words.every((w) => hay.includes(w))) return 0;
  return norm(a.label).startsWith(norm(q)) ? 3 : 2;
}

export function CommandPalette() {
  const open = useUiStore((s) => s.dialog === 'palette');
  const setDialog = useUiStore((s) => s.openDialog);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const results = useMemo(() => {
    if (!open) return [];
    return availableActions()
      .map((a) => ({ a, s: score(a, query) }))
      .filter((x) => x.s > 0)
      .sort((x, y) => y.s - x.s)
      .map((x) => x.a);
  }, [query, open]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setIndex(0);
    }
  }, [open]);
  useEffect(() => setIndex(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const run = (a: AppAction | undefined) => {
    if (!a) return;
    setDialog(null);
    requestAnimationFrame(() => a.run());
  };

  let lastGroup = '';
  return (
    <D.Root open={open} onOpenChange={(o) => setDialog(o ? 'palette' : null)}>
      <AnimatePresence>
        {open && (
          <D.Portal forceMount>
            <D.Overlay asChild forceMount>
              <motion.div className="fixed inset-0 z-[80] bg-black/40" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.12 }} />
            </D.Overlay>
            <D.Content asChild forceMount>
              <motion.div
                className="mz-pop fixed top-[14vh] left-1/2 z-[81] w-[calc(100vw-32px)] max-w-[600px] overflow-hidden rounded-xl border border-line bg-panel outline-none"
                style={{ x: '-50%' }}
                initial={{ opacity: 0, y: -8, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, scale: 0.98 }}
                transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
              >
                <D.Title className="sr-only">Palette de commandes</D.Title>
                <D.Description className="sr-only">Recherchez une action et validez avec Entrée</D.Description>
                <div className="flex items-center gap-2.5 border-b border-line px-4">
                  <Search className="size-4 text-fg-subtle" />
                  <input
                    autoFocus
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setIndex((i) => Math.min(results.length - 1, i + 1));
                      } else if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        setIndex((i) => Math.max(0, i - 1));
                      } else if (e.key === 'Enter') {
                        e.preventDefault();
                        run(results[index]);
                      }
                    }}
                    placeholder="Rechercher une action, un outil, une vue…"
                    className="h-12 flex-1 bg-transparent text-[14px] text-fg outline-none placeholder:text-fg-subtle"
                  />
                  <Kbd keys="Esc" />
                </div>
                <div ref={listRef} className="mz-scroll max-h-[min(420px,60vh)] overflow-y-auto p-1.5">
                  {results.length === 0 && <p className="px-3 py-8 text-center text-[13px] text-fg-muted">Aucune action ne correspond à « {query} ».</p>}
                  {results.map((a, i) => {
                    const header = !query && a.group !== lastGroup ? a.group : null;
                    lastGroup = a.group;
                    return (
                      <div key={a.id}>
                        {header && <p className="px-2.5 pt-2.5 pb-1 text-[11px] font-medium tracking-wide text-fg-subtle uppercase">{header}</p>}
                        <button
                          type="button"
                          data-index={i}
                          onMouseMove={() => setIndex(i)}
                          onClick={() => run(a)}
                          className={cn('flex h-9 w-full items-center gap-3 rounded-lg px-2.5 text-left text-[13px] text-fg', i === index && 'bg-hover')}
                        >
                          <span className="flex-1 truncate">{a.label}</span>
                          {query && <span className="text-[11px] text-fg-subtle">{a.group}</span>}
                          {a.shortcut && <Kbd keys={a.shortcut} />}
                          {i === index && <CornerDownLeft className="size-3.5 text-fg-subtle" />}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </motion.div>
            </D.Content>
          </D.Portal>
        )}
      </AnimatePresence>
    </D.Root>
  );
}
