import { create } from 'zustand';
import type { MarkupKind, Rect, StampPreset } from './types';

export type ToolId =
  | 'select'
  | 'hand'
  | 'text'
  | 'highlight'
  | 'underline'
  | 'strike'
  | 'note'
  | 'stamp'
  | 'draw'
  | 'signature'
  | 'shape'
  | 'image'
  | 'measure'
  | 'link';

export type ViewMode = 'page' | 'grid';
export type FitMode = 'none' | 'width' | 'page';
export type DialogId = 'export' | 'signature' | 'shortcuts' | 'settings' | 'palette' | 'insert' | 'report' | null;
export type InspectorTab = 'element' | 'page' | 'document';

/** 20 % : l'ajustement à la largeur d'un téléphone (384 px) descend sous 50 %. */
export const ZOOM_MIN = 0.2;
export const ZOOM_MAX = 4;
export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];

export function clampZoom(z: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z * 1000) / 1000));
}

export function nextZoomStep(z: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOM_STEPS.find((s) => s > z + 0.001) ?? ZOOM_MAX;
  return [...ZOOM_STEPS].reverse().find((s) => s < z - 0.001) ?? ZOOM_MIN;
}

export interface PasswordRequest {
  fileName: string;
  reason: 'need' | 'incorrect';
  resolve: (password: string | null) => void;
}

export interface LoadingState {
  fileName: string;
  phase: string;
  progress: number;
}

export interface ToolOptions {
  markupColors: Record<MarkupKind, string>;
  inkColor: string;
  inkWidth: number;
  stampPreset: StampPreset;
  stampLabel: string;
  shapeFill: string;
  snapToText: boolean;
  measureKind: 'distance' | 'area';
}

interface UiState {
  tool: ToolId;
  toolOptions: ToolOptions;
  viewMode: ViewMode;
  zoom: number;
  fitMode: FitMode;
  diffOpen: boolean;
  activePageId: string | null;
  selectedElementIds: string[];
  selectedPageIds: string[];
  editingTextId: string | null;
  leftOpen: boolean;
  rightOpen: boolean;
  inspectorTab: InspectorTab;
  dialog: DialogId;
  spaceHeld: boolean;
  loading: LoadingState | null;
  passwordRequest: PasswordRequest | null;
  /** Demande de défilement vers une page, ou une zone de la page (espace de base), consommée par l'espace de travail. */
  scrollRequest: { pageId: string; nonce: number; elementId?: string; rect?: Rect } | null;
  /** Point d'ancrage (coordonnées client) pour le prochain changement de zoom. */
  zoomAnchor: { clientX: number; clientY: number } | null;

  setTool(tool: ToolId): void;
  setToolOptions(patch: Partial<ToolOptions>): void;
  setViewMode(mode: ViewMode): void;
  setZoom(zoom: number, anchor?: { clientX: number; clientY: number }): void;
  setFitMode(mode: FitMode): void;
  setDiffOpen(open: boolean): void;
  setActivePage(id: string | null, opts?: { scroll?: boolean }): void;
  selectElements(ids: string[], pageId?: string): void;
  setSelectedPages(ids: string[]): void;
  setEditingText(id: string | null): void;
  setLeftOpen(open: boolean): void;
  setRightOpen(open: boolean): void;
  setInspectorTab(tab: InspectorTab): void;
  openDialog(dialog: DialogId): void;
  setSpaceHeld(held: boolean): void;
  /** Un stylet (S-Pen…) a été utilisé : le doigt fait défiler, le stylet dessine. */
  penDetected: boolean;
  /** Champs de formulaire mis en évidence (fond bleuté). */
  showFormFields: boolean;
  setShowFormFields(on: boolean): void;
  /** Mode « encadrer un tableau » (export vers Excel). */
  tablePick: boolean;
  /** Tableau extrait, en attente d'export (fenêtre d'aperçu). */
  tableResult: { pageIndex: number; rows: string[][] } | null;
  setTablePick(on: boolean): void;
  setTableResult(r: { pageIndex: number; rows: string[][] } | null): void;
  /** Pages présélectionnées pour la prochaine ouverture de l'export (extraction), indices à partir de 0. */
  exportPages: number[] | null;
  /** Ouvre l'export limité à ces pages (extraire, diviser). */
  openExportFor(pages: number[]): void;
  setPenDetected(on: boolean): void;
  setLoading(loading: LoadingState | null): void;
  setPasswordRequest(req: PasswordRequest | null): void;
  scrollToPage(pageId: string, elementId?: string): void;
  /** Amène une zone d'une page au centre de la vue (résultat de recherche…). */
  scrollToRect(pageId: string, rect: Rect): void;
  reset(): void;
}

const initialToolOptions: ToolOptions = {
  markupColors: { highlight: '#FDE047', underline: '#10B981', strike: '#F43F5E' },
  inkColor: '#1E3A8A',
  inkWidth: 1.6,
  stampPreset: 'approved',
  stampLabel: 'VALIDÉ',
  shapeFill: '#FFFFFF',
  snapToText: true,
  measureKind: 'distance',
};

export const useUiStore = create<UiState>()((set, get) => ({
  tool: 'select',
  toolOptions: initialToolOptions,
  viewMode: 'page',
  zoom: 1,
  fitMode: 'width',
  diffOpen: false,
  activePageId: null,
  selectedElementIds: [],
  selectedPageIds: [],
  editingTextId: null,
  leftOpen: true,
  rightOpen: true,
  inspectorTab: 'page',
  dialog: null,
  spaceHeld: false,
  penDetected: false,
  showFormFields: true,
  exportPages: null,
  tablePick: false,
  tableResult: null,
  loading: null,
  passwordRequest: null,
  scrollRequest: null,
  zoomAnchor: null,

  setTool(tool) {
    set({ tool, editingTextId: tool === 'select' ? get().editingTextId : null });
  },
  setToolOptions(patch) {
    set((s) => ({ toolOptions: { ...s.toolOptions, ...patch } }));
  },
  setViewMode(viewMode) {
    set({ viewMode, editingTextId: null });
  },
  setZoom(zoom, anchor) {
    set({ zoom: clampZoom(zoom), fitMode: 'none', zoomAnchor: anchor ?? null });
  },
  setFitMode(fitMode) {
    set({ fitMode, zoomAnchor: null });
  },
  setDiffOpen(diffOpen) {
    set({ diffOpen, editingTextId: null });
  },
  setActivePage(id, opts) {
    const patch: Partial<UiState> = { activePageId: id };
    if (id && opts?.scroll) patch.scrollRequest = { pageId: id, nonce: Date.now() };
    set(patch);
  },
  selectElements(ids, pageId) {
    const patch: Partial<UiState> = { selectedElementIds: ids };
    if (ids.length) patch.inspectorTab = 'element';
    else if (get().inspectorTab === 'element') patch.inspectorTab = 'page';
    if (pageId) patch.activePageId = pageId;
    if (!ids.includes(get().editingTextId ?? '')) patch.editingTextId = null;
    set(patch);
  },
  setSelectedPages(selectedPageIds) {
    set({ selectedPageIds });
  },
  setEditingText(editingTextId) {
    set({ editingTextId });
  },
  setLeftOpen(leftOpen) {
    set({ leftOpen });
  },
  setRightOpen(rightOpen) {
    set({ rightOpen });
  },
  setInspectorTab(inspectorTab) {
    set({ inspectorTab });
  },
  openDialog(dialog) {
    set({ dialog });
  },
  setPenDetected(penDetected) {
    set({ penDetected });
  },
  setShowFormFields(showFormFields) {
    set({ showFormFields });
  },
  openExportFor(exportPages) {
    set({ exportPages, dialog: 'export' });
  },
  setTablePick(tablePick) {
    set({ tablePick, viewMode: tablePick ? 'page' : get().viewMode, diffOpen: tablePick ? false : get().diffOpen, editingTextId: null });
  },
  setTableResult(tableResult) {
    set({ tableResult, tablePick: false });
  },
  setSpaceHeld(spaceHeld) {
    set({ spaceHeld });
  },
  setLoading(loading) {
    set({ loading });
  },
  setPasswordRequest(passwordRequest) {
    set({ passwordRequest });
  },
  scrollToPage(pageId, elementId) {
    set({ activePageId: pageId, scrollRequest: { pageId, nonce: Date.now(), elementId } });
  },
  scrollToRect(pageId, rect) {
    set({ activePageId: pageId, scrollRequest: { pageId, nonce: Date.now(), rect }, viewMode: 'page', diffOpen: false });
  },
  reset() {
    set({
      tool: 'select',
      viewMode: 'page',
      zoom: 1,
      fitMode: 'width',
      diffOpen: false,
      activePageId: null,
      selectedElementIds: [],
      selectedPageIds: [],
      editingTextId: null,
      inspectorTab: 'page',
      dialog: null,
      loading: null,
      scrollRequest: null,
      zoomAnchor: null,
    });
  },
}));

/** Demande un mot de passe via la boîte de dialogue (utilisé par le chargeur PDF). */
export function requestPassword(fileName: string, reason: 'need' | 'incorrect'): Promise<string | null> {
  return new Promise((resolve) => {
    useUiStore.getState().setPasswordRequest({
      fileName,
      reason,
      resolve: (pw) => {
        useUiStore.getState().setPasswordRequest(null);
        resolve(pw);
      },
    });
  });
}
