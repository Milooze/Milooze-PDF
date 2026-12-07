import { AnimatePresence, motion } from 'framer-motion';
import { ChevronDown, ChevronRight, ChevronUp, Loader2, Replace, ReplaceAll, Search, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Button, IconButton } from '@/components/ui/Button';
import { useIsMobile } from '@/hooks/useMedia';
import { cn } from '@/lib/cn';
import { MOD_LABEL } from '@/lib/platform';
import {
  closeSearch,
  goToMatch,
  nextMatch,
  prevMatch,
  replaceAll,
  replaceCurrent,
  setQuery,
  setReplacement,
  setSearchOptions,
  toggleReplace,
  useSearch,
} from '@/state/searchStore';

/** Bouton bascule à deux états (casse, mot entier). */
function Toggle({ on, label, onClick, children }: { on: boolean; label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <IconButton label={label} size="sm" active={on} onClick={onClick} className="text-[11.5px] font-semibold">
      {children}
    </IconButton>
  );
}

/**
 * Rechercher et remplacer (Ctrl/⌘ F) : un champ, le nombre de résultats,
 * les flèches pour passer de l'un à l'autre, et le remplacement en un clic.
 * Les résultats sont surlignés sur les pages ; la liste permet d'y aller
 * directement.
 */
export function SearchPanel() {
  const open = useSearch((s) => s.open);
  const replaceOpen = useSearch((s) => s.replaceOpen);
  const query = useSearch((s) => s.query);
  const replacement = useSearch((s) => s.replacement);
  const options = useSearch((s) => s.options);
  const matches = useSearch((s) => s.matches);
  const current = useSearch((s) => s.current);
  const searching = useSearch((s) => s.searching);
  const scanned = useSearch((s) => s.scanned);
  const total = useSearch((s) => s.total);
  const focusNonce = useSearch((s) => s.focusNonce);
  const replacing = useSearch((s) => s.replacing);
  const mobile = useIsMobile();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const t = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(t);
  }, [open, focusNonce]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${current}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const hasQuery = query.trim().length > 0;
  const count = matches.length;
  const status = !hasQuery
    ? ''
    : count
      ? `${current + 1} sur ${count}${searching ? '+' : ''}`
      : searching
        ? `Recherche… ${total ? Math.round((scanned / total) * 100) : 0} %`
        : 'Aucun résultat';

  const keys = (e: React.KeyboardEvent, field: 'find' | 'replace') => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      closeSearch();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (field === 'replace') {
        if (e.ctrlKey || e.metaKey) void replaceAll();
        else void replaceCurrent();
      } else if (e.shiftKey) prevMatch();
      else nextMatch();
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ duration: 0.15 }}
          data-page-ignore
          data-searching={searching ? 'true' : 'false'}
          role="search"
          aria-label="Rechercher dans le document"
          className={cn(
            'mz-glass pointer-events-auto flex flex-col overflow-hidden rounded-xl border border-line shadow-xl shadow-black/25',
            mobile ? 'w-[calc(100vw-20px)]' : 'w-[420px]',
          )}
        >
          <div className="flex items-center gap-1 p-1.5">
            <IconButton label={replaceOpen ? 'Masquer le remplacement' : 'Remplacer…'} size="sm" onClick={toggleReplace}>
              {replaceOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
            </IconButton>
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-fg-subtle" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => keys(e, 'find')}
                placeholder="Rechercher dans le document"
                aria-label="Texte à rechercher"
                className="h-8 w-full rounded-md border border-line bg-subtle pr-[86px] pl-7 text-[13px] text-fg outline-none placeholder:text-fg-subtle focus:border-accent/60 focus:ring-2 focus:ring-accent/20"
              />
              <span
                className={cn('pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-[11px] whitespace-nowrap tabular-nums', count ? 'text-fg-muted' : 'text-fg-subtle')}
                aria-live="polite"
              >
                {searching && !count && <Loader2 className="mr-1 inline size-3 animate-spin" />}
                {status}
              </span>
            </div>
            <Toggle label="Respecter la casse et les accents" on={options.matchCase} onClick={() => setSearchOptions({ matchCase: !options.matchCase })}>
              Aa
            </Toggle>
            <Toggle label="Mot entier" on={options.wholeWord} onClick={() => setSearchOptions({ wholeWord: !options.wholeWord })}>
              <span className="underline decoration-1 underline-offset-2">ab</span>
            </Toggle>
            <IconButton label="Résultat précédent" shortcut="Shift+Enter" size="sm" disabled={!count} onClick={prevMatch}>
              <ChevronUp className="size-4" />
            </IconButton>
            <IconButton label="Résultat suivant" shortcut="Enter" size="sm" disabled={!count} onClick={nextMatch}>
              <ChevronDown className="size-4" />
            </IconButton>
            <IconButton label="Fermer" shortcut="Escape" size="sm" onClick={closeSearch}>
              <X className="size-4" />
            </IconButton>
          </div>

          {replaceOpen && (
            <div className="flex items-center gap-1 px-1.5 pb-1.5 pl-[38px]">
              <input
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
                onKeyDown={(e) => keys(e, 'replace')}
                placeholder="Remplacer par"
                aria-label="Texte de remplacement"
                className="h-8 min-w-0 flex-1 rounded-md border border-line bg-subtle px-2 text-[13px] text-fg outline-none placeholder:text-fg-subtle focus:border-accent/60 focus:ring-2 focus:ring-accent/20"
              />
              <Button size="sm" variant="subtle" icon={<Replace className="size-3.5" />} disabled={!count || replacing} onClick={() => void replaceCurrent()} title="Remplacer ce résultat (Entrée)">
                Remplacer
              </Button>
              <Button
                size="sm"
                variant="primary"
                icon={replacing ? <Loader2 className="size-3.5 animate-spin" /> : <ReplaceAll className="size-3.5" />}
                disabled={!count || replacing}
                onClick={() => void replaceAll()}
                title={`Remplacer les ${count} résultats (${MOD_LABEL}+Entrée)`}
              >
                Tout
              </Button>
            </div>
          )}

          {replaceOpen && count > 0 && (
            <p className="border-t border-line px-3 py-1.5 text-[11px] leading-snug text-fg-subtle">
              Le texte remplacé garde la police, la couleur et la taille d’origine. Annulable avec {MOD_LABEL}+Z.
            </p>
          )}

          {count > 0 && (
            <div ref={listRef} className="mz-scroll max-h-[min(260px,40vh)] overflow-y-auto border-t border-line py-1">
              {matches.slice(0, 500).map((m, i) => (
                <button
                  key={m.key}
                  type="button"
                  data-index={i}
                  onClick={() => goToMatch(i)}
                  className={cn('flex w-full items-baseline gap-2 px-3 py-1 text-left text-[12px] hover:bg-hover', i === current && 'bg-accent-soft')}
                >
                  <span className="w-11 shrink-0 text-[10.5px] text-fg-subtle tabular-nums">p. {m.pageIndex + 1}</span>
                  <span className="min-w-0 flex-1 truncate text-fg-muted">
                    {m.before}
                    <mark className="rounded-[2px] bg-[#FDE047]/70 px-0.5 text-fg">{m.match}</mark>
                    {m.after}
                  </span>
                </button>
              ))}
              {count > 500 && <p className="px-3 py-1 text-[11px] text-fg-subtle">… et {count - 500} autres résultats (flèches pour les parcourir)</p>}
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Surlignage des résultats d'une page (espace de base, à l'échelle de la page). */
export function SearchHighlights({ pageId }: { pageId: string }) {
  const open = useSearch((s) => s.open);
  const matches = useSearch((s) => s.matches);
  const current = useSearch((s) => s.current);
  if (!open || !matches.length) return null;
  const currentKey = matches[current]?.key;
  return (
    <>
      {matches.map((m) =>
        m.pageId === pageId
          ? m.rects.map((r, i) => (
              <div
                key={`${m.key}-${i}`}
                className="pointer-events-none absolute rounded-[1px]"
                style={{
                  left: r.x - 0.5,
                  top: r.y - 0.5,
                  width: r.w + 1,
                  height: r.h + 1,
                  background: m.key === currentKey ? 'rgb(249 115 22 / 0.45)' : 'rgb(253 224 71 / 0.5)',
                  outline: m.key === currentKey ? '1.5px solid rgb(234 88 12 / 0.9)' : undefined,
                  mixBlendMode: 'multiply',
                }}
              />
            ))
          : null,
      )}
    </>
  );
}
