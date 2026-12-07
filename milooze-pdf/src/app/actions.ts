/**
 * Actions de l'application, partagées par la palette de commandes et les
 * raccourcis clavier.
 */
import { addBookmarkForPage } from '@/state/bookmarkActions';
import { linkUrls } from '@/state/linkActions';
import { activateTool } from '@/components/canvas/ToolPalette';
import { compareWithRevision } from '@/state/revisionStore';
import { TEMPLATES, deleteElements, duplicateElements, rotatePages, setPageStatus } from '@/state/commands';
import { acceptAll, rejectAll, reviewDocument, reviewPage } from '@/state/aiStore';
import { getDoc, useDocStore } from '@/state/documentStore';
import { openFromPicker } from '@/state/fileActions';
import { deletePagesWithUndo, goToPage, insertBlankAfterActive, insertPdfAfterActive, insertTemplateAfterActive } from '@/state/pageActions';
import { closeDocument, openSample, saveProjectFile } from '@/state/session';
import { openSearch } from '@/state/searchStore';
import { useSettings } from '@/state/settingsStore';
import { toast } from '@/state/toastStore';
import { nextZoomStep, useUiStore, type ToolId } from '@/state/uiStore';

export interface AppAction {
  id: string;
  label: string;
  group: 'Fichier' | 'Édition' | 'Affichage' | 'Outils' | 'Page' | 'Document';
  shortcut?: string;
  keywords?: string;
  needsDoc?: boolean;
  run: () => void;
}

const ui = () => useUiStore.getState();
const activeId = () => ui().activePageId;

export function undo() {
  const label = useDocStore.getState().undo();
  if (label) toast.info(`Annulé : ${label}`);
}

export function redo() {
  const label = useDocStore.getState().redo();
  if (label) toast.info(`Rétabli : ${label}`);
}

const TOOL_ACTIONS: [ToolId, string, string][] = [
  ['select', 'Outil Sélection', 'V'],
  ['hand', 'Outil Main', 'H'],
  ['text', 'Outil Texte', 'T'],
  ['shape', 'Outil Masque', 'M'],
  ['highlight', 'Surligner', 'L'],
  ['underline', 'Souligner', 'U'],
  ['strike', 'Barrer', 'X'],
  ['note', 'Note adhésive', 'N'],
  ['stamp', 'Tampon', 'S'],
  ['draw', 'Dessin à main levée', 'D'],
  ['signature', 'Signer le document', 'G'],
  ['image', 'Insérer une image', 'I'],
  ['measure', 'Mesurer (distance, surface)', 'K'],
  ['link', 'Lien (adresse web ou page)', 'W'],
];

export function getActions(): AppAction[] {
  return [
    { id: 'open', label: 'Ouvrir un PDF ou un projet…', group: 'Fichier', shortcut: 'Mod+O', run: () => void openFromPicker() },
    { id: 'sample', label: 'Ouvrir le document d’exemple', group: 'Fichier', keywords: 'demo démo', run: () => void openSample() },
    { id: 'export', label: 'Exporter…', group: 'Fichier', shortcut: 'Mod+S', needsDoc: true, keywords: 'pdf télécharger enregistrer', run: () => ui().openDialog('export') },
    { id: 'save-project', label: 'Enregistrer le projet (.milooze.json)', group: 'Fichier', shortcut: 'Mod+Shift+S', needsDoc: true, run: saveProjectFile },
    {
      id: 'extract-pages',
      label: 'Extraire ou diviser des pages…',
      group: 'Fichier',
      needsDoc: true,
      keywords: 'extraire diviser découper séparer split pages pdf',
      run: () => {
        const doc = getDoc();
        const i = doc?.pages.findIndex((p) => p.id === activeId()) ?? -1;
        ui().openExportFor([Math.max(0, i)]);
      },
    },
    {
      id: 'table-excel',
      label: 'Exporter un tableau vers Excel…',
      group: 'Fichier',
      needsDoc: true,
      keywords: 'tableau excel xlsx tableur nomenclature csv extraire',
      run: () => ui().setTablePick(true),
    },
    {
      id: 'review-report',
      label: 'Rapport de relecture (PDF, Excel)…',
      group: 'Fichier',
      needsDoc: true,
      keywords: 'rapport relecture synthèse bilan modifications notes tampons excel pdf compte rendu',
      run: () => ui().openDialog('report'),
    },
    {
      id: 'link-urls',
      label: 'Rendre les adresses web cliquables (tout le document)',
      group: 'Édition',
      needsDoc: true,
      keywords: 'lien url hyperlien web courriel mail cliquable',
      run: () => void linkUrls(),
    },
    {
      id: 'bookmark-here',
      label: 'Ajouter un signet sur cette page',
      group: 'Édition',
      needsDoc: true,
      keywords: 'signet sommaire plan marque-page bookmark',
      run: () => {
        const id = activeId() ?? getDoc()?.pages[0]?.id;
        if (id) void addBookmarkForPage(id).then((b) => b && toast.success('Signet ajouté', 'Renommez-le dans le panneau Signets (à gauche).'));
      },
    },
    {
      id: 'compare-revision',
      label: 'Comparer avec une autre révision…',
      group: 'Fichier',
      needsDoc: true,
      keywords: 'comparer révision plan indice version ancienne nouvelle superposer différences diff',
      run: () => void compareWithRevision(),
    },
    { id: 'insert-pdf', label: 'Insérer les pages d’un PDF…', group: 'Fichier', needsDoc: true, keywords: 'fusionner merge', run: () => void insertPdfAfterActive() },
    { id: 'close', label: 'Fermer le document', group: 'Fichier', needsDoc: true, run: () => void closeDocument() },

    { id: 'undo', label: 'Annuler', group: 'Édition', shortcut: 'Mod+Z', needsDoc: true, run: undo },
    { id: 'redo', label: 'Rétablir', group: 'Édition', shortcut: 'Mod+Shift+Z', needsDoc: true, run: redo },
    { id: 'search', label: 'Rechercher dans le document', group: 'Édition', shortcut: 'Mod+F', needsDoc: true, keywords: 'trouver chercher find', run: () => openSearch() },
    { id: 'replace', label: 'Rechercher et remplacer', group: 'Édition', shortcut: 'Mod+H', needsDoc: true, keywords: 'remplacer substituer corriger partout replace', run: () => openSearch(true) },
    { id: 'duplicate', label: 'Dupliquer la sélection', group: 'Édition', shortcut: 'Mod+D', needsDoc: true, run: () => duplicateElements(ui().selectedElementIds) },
    { id: 'delete', label: 'Supprimer la sélection', group: 'Édition', shortcut: 'Del', needsDoc: true, run: () => deleteElements(ui().selectedElementIds) },

    { id: 'view-page', label: 'Vue page', group: 'Affichage', needsDoc: true, run: () => ui().setViewMode('page') },
    { id: 'view-grid', label: 'Vue grille', group: 'Affichage', shortcut: 'Shift+G', needsDoc: true, run: () => ui().setViewMode(ui().viewMode === 'grid' ? 'page' : 'grid') },
    { id: 'diff', label: 'Comparer original IA ↔ version raffinée', group: 'Affichage', shortcut: 'Shift+C', needsDoc: true, keywords: 'diff différences', run: () => ui().setDiffOpen(!ui().diffOpen) },
    { id: 'zoom-in', label: 'Zoom avant', group: 'Affichage', shortcut: 'Mod+=', needsDoc: true, run: () => ui().setZoom(nextZoomStep(ui().zoom, 1)) },
    { id: 'zoom-out', label: 'Zoom arrière', group: 'Affichage', shortcut: 'Mod+-', needsDoc: true, run: () => ui().setZoom(nextZoomStep(ui().zoom, -1)) },
    { id: 'zoom-100', label: 'Taille réelle (100 %)', group: 'Affichage', shortcut: 'Mod+0', needsDoc: true, run: () => ui().setZoom(1) },
    { id: 'fit-page', label: 'Ajuster à la page', group: 'Affichage', shortcut: 'Shift+1', needsDoc: true, run: () => ui().setFitMode('page') },
    { id: 'fit-width', label: 'Ajuster à la largeur', group: 'Affichage', shortcut: 'Shift+2', needsDoc: true, run: () => ui().setFitMode('width') },
    { id: 'toggle-left', label: 'Afficher / masquer les pages', group: 'Affichage', shortcut: '[', needsDoc: true, run: () => ui().setLeftOpen(!ui().leftOpen) },
    { id: 'toggle-right', label: 'Afficher / masquer l’inspecteur', group: 'Affichage', shortcut: ']', needsDoc: true, run: () => ui().setRightOpen(!ui().rightOpen) },
    { id: 'theme', label: 'Basculer thème clair / sombre', group: 'Affichage', keywords: 'dark light mode', run: () => useSettings.getState().toggleTheme() },
    { id: 'shortcuts', label: 'Raccourcis clavier', group: 'Affichage', shortcut: '?', run: () => ui().openDialog('shortcuts') },
    { id: 'settings', label: 'Paramètres', group: 'Affichage', keywords: 'clé api claude auteur', run: () => ui().openDialog('settings') },

    ...TOOL_ACTIONS.map(([tool, label, shortcut]) => ({
      id: `tool-${tool}`,
      label,
      group: 'Outils' as const,
      shortcut,
      needsDoc: true,
      run: () => activateTool(tool),
    })),

    { id: 'next-page', label: 'Page suivante', group: 'Page', shortcut: 'PageDown', needsDoc: true, run: () => goToPage(1) },
    { id: 'prev-page', label: 'Page précédente', group: 'Page', shortcut: 'PageUp', needsDoc: true, run: () => goToPage(-1) },
    { id: 'rotate-cw', label: 'Pivoter la page (horaire)', group: 'Page', shortcut: 'R', needsDoc: true, run: () => activeId() && rotatePages([activeId()!], 90) },
    { id: 'rotate-ccw', label: 'Pivoter la page (antihoraire)', group: 'Page', shortcut: 'Shift+R', needsDoc: true, run: () => activeId() && rotatePages([activeId()!], -90) },
    { id: 'insert-blank', label: 'Insérer une page vierge', group: 'Page', needsDoc: true, run: () => insertBlankAfterActive() },
    ...TEMPLATES.map((t) => ({ id: `tpl-${t.id}`, label: `Insérer : ${t.name}`, group: 'Page' as const, needsDoc: true, keywords: 'modèle template', run: () => insertTemplateAfterActive(t.id) })),
    { id: 'approve', label: 'Marquer la page comme approuvée', group: 'Page', needsDoc: true, run: () => activeId() && setPageStatus([activeId()!], 'approved') },
    { id: 'review', label: 'Marquer la page « À réviser »', group: 'Page', needsDoc: true, run: () => activeId() && setPageStatus([activeId()!], 'review') },
    { id: 'delete-page', label: 'Supprimer la page active', group: 'Page', needsDoc: true, run: () => activeId() && deletePagesWithUndo([activeId()!]) },
    {
      id: 'ai-review-page',
      label: 'Réviser la page avec Claude',
      group: 'Page',
      needsDoc: true,
      keywords: 'ia ai correction relecture orthographe',
      run: () => {
        const page = getDoc()?.pages.find((p) => p.id === activeId());
        if (page) void reviewPage(page);
      },
    },
    {
      id: 'ai-review-document',
      label: 'Réviser tout le document avec Claude',
      group: 'Document',
      needsDoc: true,
      keywords: 'ia ai correction relecture orthographe toutes pages',
      run: () => {
        ui().setRightOpen(true);
        ui().setInspectorTab('document');
        void reviewDocument();
      },
    },
    { id: 'ai-accept-all', label: 'Accepter toutes les propositions de Claude', group: 'Document', needsDoc: true, keywords: 'ia valider', run: () => void acceptAll() },
    { id: 'ai-reject-all', label: 'Rejeter toutes les propositions de Claude', group: 'Document', needsDoc: true, keywords: 'ia refuser', run: () => rejectAll() },

    { id: 'branding', label: 'Image de marque (en-tête, pied, filigrane)', group: 'Document', needsDoc: true, keywords: 'header footer watermark numéro', run: () => { ui().setRightOpen(true); ui().setInspectorTab('document'); } },
  ];
}

export function availableActions(): AppAction[] {
  const hasDoc = !!getDoc();
  return getActions().filter((a) => !a.needsDoc || hasDoc);
}
