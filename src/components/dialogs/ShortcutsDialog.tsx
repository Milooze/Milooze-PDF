import { Keyboard } from 'lucide-react';
import { Dialog } from '@/components/ui/Dialog';
import { Kbd } from '@/components/ui/Kbd';
import { useUiStore } from '@/state/uiStore';

const GROUPS: { title: string; items: [string, string][] }[] = [
  {
    title: 'Général',
    items: [
      ['Palette de commandes', 'Mod+K'],
      ['Annuler', 'Mod+Z'],
      ['Rétablir', 'Mod+Shift+Z'],
      ['Exporter', 'Mod+S'],
      ['Enregistrer le projet', 'Mod+Shift+S'],
      ['Ouvrir', 'Mod+O'],
      ['Rechercher', 'Mod+F'],
      ['Rechercher et remplacer', 'Mod+H'],
      ['Résultat suivant / précédent', 'F3'],
      ['Copier / couper / coller', 'Mod+C'],
      ['Raccourcis', '?'],
    ],
  },
  {
    title: 'Navigation',
    items: [
      ['Panoramique', 'Space'],
      ['Zoom avant / arrière', 'Mod+='],
      ['Zoom à la molette', 'Mod+molette'],
      ['Taille réelle', 'Mod+0'],
      ['Ajuster à la page', 'Shift+1'],
      ['Ajuster à la largeur', 'Shift+2'],
      ['Page suivante / précédente', 'PageDown'],
      ['Vue grille', 'Shift+G'],
      ['Mode Diff', 'Shift+C'],
      ['Panneaux latéraux', '['],
    ],
  },
  {
    title: 'Outils',
    items: [
      ['Sélection', 'V'],
      ['Main', 'H'],
      ['Texte', 'T'],
      ['Masque', 'M'],
      ['Mesure (distance, surface)', 'K'],
      ['Surligner', 'L'],
      ['Souligner', 'U'],
      ['Barrer', 'X'],
      ['Note', 'N'],
      ['Tampon', 'S'],
      ['Dessin', 'D'],
      ['Signature', 'G'],
      ['Image', 'I'],
    ],
  },
  {
    title: 'Édition',
    items: [
      ['Modifier le texte sélectionné', 'Enter'],
      ['Terminer la saisie', 'Esc'],
      ['Dupliquer', 'Mod+D'],
      ['Tout sélectionner (page)', 'Mod+A'],
      ['Supprimer', 'Del'],
      ['Déplacer de 1 / 10 pt', 'Shift+←'],
      ['Pivoter la page', 'R'],
      ['Sélection multiple', 'Shift+clic'],
    ],
  },
];

export function ShortcutsDialog() {
  const open = useUiStore((s) => s.dialog === 'shortcuts');
  const setDialog = useUiStore((s) => s.openDialog);
  return (
    <Dialog open={open} onOpenChange={(o) => setDialog(o ? 'shortcuts' : null)} title="Raccourcis clavier" icon={<Keyboard className="size-4" />} width={760}>
      <div className="grid grid-cols-1 gap-x-8 gap-y-5 sm:grid-cols-2">
        {GROUPS.map((g) => (
          <div key={g.title}>
            <p className="mb-2 text-[11px] font-semibold tracking-wide text-fg-subtle uppercase">{g.title}</p>
            <ul className="space-y-1">
              {g.items.map(([label, keys]) => (
                <li key={label} className="flex h-7 items-center justify-between text-[12.5px] text-fg-muted">
                  <span>{label}</span>
                  <span className="flex gap-1">
                    {keys.includes('molette') ? (
                      <>
                        <Kbd keys="Mod" />
                        <Kbd keys="molette" />
                      </>
                    ) : (
                      <Kbd keys={keys} />
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Dialog>
  );
}
